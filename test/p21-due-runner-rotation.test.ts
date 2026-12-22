import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"
import { randomUUID } from "node:crypto"
import type { DueDetailedInput, DueRunner, Scriptum, Store, StoreTransaction } from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import { createScriptum } from "../src/index.ts"
import { blocks, content, createWorld, organization, unwrap, type World } from "./support/world.ts"

let world: World
let now = Date.parse("2030-01-01T00:00:00Z")
let sequence = 0

beforeAll(async () => { world = await createWorld(1, { clock: { now: () => new Date(now) } }) })
afterAll(async () => { await world?.close() })

beforeEach(async () => {
  world.telemetry.length = 0
  world.policy.failure = undefined
  await world.db.fresh("UPDATE scriptum_schedules SET state='cancelled', failure_code=NULL WHERE state='scheduled'")
})

const detailed = (service: Scriptum) => (service as Scriptum & DueRunner).runDuePublicationsDetailed

async function dueFixture(offset: number, publishAt?: string) {
  const org = organization(world)
  const ctx = org.editor
  const one = world.instances[0]!
  world.policy.grant(org.id, `actor:${ctx.actor.id}`, ["publication.schedule"], ["en"])
  const index = ++sequence
  const { postId, revisionId } = unwrap(await one.createPost(ctx, { language: "en", ...content(`Post ${index}`, `post-${index}`) }))
  const ref = { postId, language: "en", revisionId }
  unwrap(await one.submitForReview(ctx, ref))
  unwrap(await one.approve(ctx, ref))
  const { scheduleId } = unwrap(await one.schedulePublication(ctx, {
    ...ref, expectedPublishedRevisionId: null, publishAt: new Date(now + offset).toISOString(),
  }))
  if (publishAt) await world.db.fresh("UPDATE scriptum_schedules SET publish_at=$1::timestamptz WHERE organization_id=$2 AND id=$3", [publishAt, org.id, scheduleId])
  const state = async () => (await world.db.fresh<{ state: string }>("SELECT state FROM scriptum_schedules WHERE organization_id=$1 AND id=$2", [org.id, scheduleId]))[0]?.state
  return { org, ctx, one, scheduleId, state, postId, revisionId }
}

it("G17: detailed rotation orders by (publish_at, id, organization_id), fixes cutoff and completes cycles", async () => {
  const a = await dueFixture(1000, "2030-01-01T00:00:01.000001Z")
  const b = await dueFixture(1000, "2030-01-01T00:00:01.000002Z")
  // Same id and instant in two organizations: organization_id breaks the tie.
  const shared = randomUUID()
  const orgA = "org-" + randomUUID()
  const orgB = "org-" + randomUUID()
  const worldPolicy = world.policy
  const service = world.instances[0]!
  const one = world.instances[0]!
  const make = async (orgId: string) => {
    const ctx = { organizationId: orgId, actor: { id: `editor-${orgId}`, kind: "human" as const } }
    worldPolicy.grant(orgId, `actor:${ctx.actor.id}`, ["publication.schedule", "publication.publish", "translation.request"], ["en"])
    worldPolicy.grant(orgId, `actor:${ctx.actor.id}`, ["post.create", "revision.edit", "revision.submit", "revision.approve"], ["en"])
    const { postId, revisionId } = unwrap(await one.createPost(ctx, { language: "en", ...content(`Shared ${orgId}`, `shared-${orgId.slice(-4)}`) }))
    const ref = { postId, language: "en", revisionId }
    unwrap(await one.submitForReview(ctx, ref))
    unwrap(await one.approve(ctx, ref))
    const { scheduleId } = unwrap(await one.schedulePublication(ctx, { ...ref, expectedPublishedRevisionId: null, publishAt: new Date(now + 500).toISOString() }))
    await world.db.fresh("UPDATE scriptum_schedules SET id=$1::uuid, publish_at='2030-01-01T00:00:00.900000Z'::timestamptz WHERE organization_id=$2 AND id=$3::uuid", [shared, orgId, scheduleId])
    return { orgId, scheduleId: shared }
  }
  const first = await make(orgA)
  const second = await make(orgB)
  // Clock has microsecond .900000 already; cutoff becomes .900000, so the two .000001 floors are after cutoff.
  now = Date.parse("2030-01-01T00:00:01Z")
  world.telemetry.length = 0
  const page1 = unwrap(await detailed(service)({ limit: 1, rotation: { cursor: null } }))
  expect(page1.examined).toBe(1)
  expect(page1.items).toHaveLength(1)
  expect(page1.rotation.cycleComplete).toBe(false)
  expect(page1.rotation.cursor).toEqual(expect.any(String))
  const firstOrgRow = await world.db.fresh<{ organization_id: string; state: string }>("SELECT organization_id, state FROM scriptum_schedules WHERE id=$1::uuid ORDER BY organization_id", [shared])
  expect(firstOrgRow.map(r => r.organization_id)).toEqual([first.orgId, second.orgId].sort())
  expect(firstOrgRow[0]!.state).toBe("executed")
  expect(firstOrgRow[1]!.state).toBe("scheduled")
  // a/b are scheduled at .000001/.000002 after cutoff 1.000000; only shared has <= cutoff.
  expect(await a.state()).toBe("scheduled")
  expect(await b.state()).toBe("scheduled")
  // Advance the clock: cutoff stays fixed from the cursor, so a/b (after cutoff) are not in this cycle.
  now += 86_400_000
  const page2 = unwrap(await detailed(service)({ limit: 2, rotation: { cursor: page1.rotation.cursor } }))
  expect(page2.examined).toBe(1)
  expect(page2.rotation).toEqual({ cursor: null, cycleComplete: true })
  const secondOrgRow = await world.db.fresh<{ state: string }>("SELECT state FROM scriptum_schedules WHERE organization_id=$1 AND id=$2::uuid", [second.orgId, shared])
  expect(secondOrgRow[0]!.state).toBe("executed")
  const next = unwrap(await detailed(service)({ limit: 2, rotation: { cursor: null } }))
  expect(next.examined).toBe(2)
  expect(await a.state()).toBe("executed")
  expect(await b.state()).toBe("executed")
  for (const event of world.telemetry) {
    if (event.command === "runDuePublications.item") {
      expect(Object.keys(event).sort()).toEqual(["command", "durationMs", "due", "outcome", "packageVersion", "policyAttempts"].sort())
      expect(event.agent).toBeUndefined()
      expect(Object.keys(event.due!).sort()).toEqual(["result"])
    } else {
      expect(event.command).toBe("runDuePublicationsDetailed")
      expect(Object.keys(event).sort()).toEqual(["command", "durationMs", "outcome", "packageVersion", "policyAttempts"])
      expect(event.due).toBeUndefined()
    }
  }
})

it("G17: cutoff is fixed between pages and failed items never block the batch", async () => {
  const a = await dueFixture(1000)
  const b = await dueFixture(2000)
  now += 3000
  // First item fails with access_denied (run still fails and stays failed/scheduled? schedule becomes failed terminal).
  await world.policy.revoke(a.org.id, `actor:${a.ctx.actor.id}`, ["publication.publish"], ["en"])
  const first = unwrap(await detailed(world.instances[0]!)({ limit: 1, rotation: { cursor: null } }))
  expect(first.examined).toBe(1)
  expect(first.failed).toBe(1)
  expect(first.items[0]).toMatchObject({ result: "failed", failureCode: "access_denied" })
  expect(first.rotation.cycleComplete).toBe(false)
  expect(await a.state()).toBe("failed")
  now += 1000
  const second = unwrap(await detailed(world.instances[0]!)({ limit: 2, rotation: { cursor: first.rotation.cursor } }))
  expect(second.executed).toBe(1)
  expect(second.rotation).toEqual({ cursor: null, cycleComplete: true })
  expect(await b.state()).toBe("executed")
  const failedEvent = world.telemetry.find(e => e.command === "runDuePublications.item" && e.due?.result === "failed")!
  expect(Object.keys(failedEvent.due!).sort()).toEqual(["failureCode", "result"])
  expect(failedEvent.due).toEqual({ result: "failed", failureCode: "access_denied" })
})

it("G17: invalid cursor and missing rotation are rejected before the store; missing listDuePage is invalid_input", async () => {
  let transactions = 0
  let listed = 0
  const base = createPostgresStore({ pool: world.db.pool() })
  const store: Store = {
    transaction: work => { transactions += 1; return base.transaction(tx => work(tx)) },
  }
  const service = createScriptum({ store, policy: world.policy, blocks, languages: ["en", "pt-BR", "es"], clock: { now: () => new Date(now) }, telemetry: { record: e => { world.telemetry.push(e) } } })
  await expect(detailed(service)({ limit: 1 } as unknown as DueDetailedInput)).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } })
  expect(transactions).toBe(0)
  for (const cursor of ["nope", "c1." + Buffer.from(JSON.stringify({ v: 1, k: "due", cutoff: "2030-02-30T00:00:00.000000Z", publishAt: "2030-01-01T00:00:00.000000Z", id: randomUUID(), organizationId: "o" })).toString("base64url"), "c1." + Buffer.from(JSON.stringify({ v: 1, k: "due", cutoff: "2030-01-01T00:00:01.000000Z", publishAt: "2030-01-01T00:00:02.000000Z", id: randomUUID(), organizationId: "o" })).toString("base64url")]) {
    const result = await detailed(service)({ limit: 1, rotation: { cursor } })
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } })
    expect(result.ok === false && result.error.issues?.[0]?.path).toBe("rotation.cursor")
  }
  expect(transactions).toBe(0)
  // Legacy store without listDuePage: invalid_input without falling back to listDue.
  const legacyStore: Store = {
    transaction: work => base.transaction(tx => work({ ...tx, listDuePage: undefined, listDue: async () => { listed += 1; return [] } } as unknown as StoreTransaction)),
  }
  const legacy = createScriptum({ store: legacyStore, policy: world.policy, blocks, languages: ["en", "pt-BR", "es"], clock: { now: () => new Date(now) } })
  const result = await detailed(legacy)({ limit: 1, rotation: { cursor: null } })
  expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } })
  expect(listed).toBe(0)
})

it("G17: inconsistent adapter page is a contract failure recorded as internal_error before any item", async () => {
  const a = await dueFixture(1000)
  now += 2000
  const base = createPostgresStore({ pool: world.db.pool() })
  const store: Store = {
    transaction: work => base.transaction(tx => work({
      ...tx,
      listDuePage: async () => ({
        rows: [{
          id: randomUUID(), organizationId: a.org.id, postId: a.postId, language: "en", revisionId: a.revisionId,
          expectedPublishedRevisionId: null, actorId: a.ctx.actor.id, publishAt: new Date(now), state: "scheduled", failureCode: null,
          dueKey: "2030-01-01T00:00:00.000000Z",
        }],
        hasMore: true,
      }),
    })),
  }
  const service = createScriptum({ store, policy: world.policy, blocks, languages: ["en", "pt-BR", "es"], clock: { now: () => new Date(now) }, telemetry: { record: e => { world.telemetry.push(e) } } })
  await expect(detailed(service)({ limit: 2, rotation: { cursor: null } })).rejects.toThrow(/Due page contract violation/)
  expect(await a.state()).toBe("scheduled")
  const events = world.telemetry.filter(e => e.command === "runDuePublicationsDetailed")
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({ command: "runDuePublicationsDetailed", outcome: "internal_error" })
  expect(world.telemetry.some(e => e.command === "runDuePublications.item")).toBe(false)
})

it("G17: unexpected listing error emits one internal_error invocation event and is rethrown", async () => {
  const base = createPostgresStore({ pool: world.db.pool() })
  const store: Store = {
    transaction: work => base.transaction(tx => work({ ...tx, listDuePage: async () => { throw new TypeError("listing bug") } })),
  }
  const events: typeof world.telemetry = []
  const service = createScriptum({ store, policy: world.policy, blocks, languages: ["en", "pt-BR", "es"], clock: { now: () => new Date(now) }, telemetry: { record: e => { events.push(e) } } })
  await expect(detailed(service)({ limit: 1, rotation: { cursor: null } })).rejects.toThrow(/listing bug/)
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({ command: "runDuePublicationsDetailed", outcome: "internal_error" })
  expect(events[0]!.due).toBeUndefined()
})
