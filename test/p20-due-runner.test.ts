import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"
import * as core from "../src/index.ts"
import * as postgres from "../src/postgres/index.ts"
import * as mcp from "../src/mcp/index.ts"
import {
  createScriptum,
  type PolicyPort,
  type Scriptum,
  type Store,
  type StoreTransaction,
  type TelemetryEvent,
  type TelemetryPort,
} from "../src/index.ts"
import { Failure } from "../src/core/failure.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import { createAuthoringTools } from "../src/mcp/index.ts"
import { blocks, content, createWorld, organization, unwrap, type World } from "./support/world.ts"

const version = (JSON.parse(readFileSync(resolve(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string }).version
let world: World
let now = Date.parse("2030-01-01T00:00:00Z")
let sequence = 0

beforeAll(async () => { world = await createWorld(1, { clock: { now: () => new Date(now) } }) })
afterAll(async () => { await world?.close() })

beforeEach(async () => {
  for (const name of Object.keys(world.hooks)) delete world.hooks[name as keyof typeof world.hooks]
  world.telemetry.length = 0
  world.policy.failure = undefined
  await world.db.fresh("UPDATE scriptum_schedules SET state='cancelled', failure_code=NULL WHERE state='scheduled'")
})

async function dueFixture(options: { offset?: number; title?: string; slug?: string } = {}) {
  const offset = options.offset ?? 1000
  const org = organization(world)
  const ctx = org.editor
  const one = world.instances[0]!
  const principal = `actor:${ctx.actor.id}`
  world.policy.grant(org.id, principal, ["publication.schedule"], ["en"])
  const index = ++sequence
  const title = options.title ?? `Post ${index}`
  const slug = options.slug ?? `post-${index}`
  const { postId, revisionId } = unwrap(await one.createPost(ctx, { language: "en", ...content(title, slug) }))
  const ref = { postId, language: "en", revisionId }
  unwrap(await one.submitForReview(ctx, ref))
  unwrap(await one.approve(ctx, ref))
  const { scheduleId } = unwrap(await one.schedulePublication(ctx, {
    ...ref, expectedPublishedRevisionId: null, publishAt: new Date(now + offset).toISOString(),
  }))
  const states = () => world.db.fresh("SELECT state, failure_code FROM scriptum_schedules WHERE organization_id=$1", [org.id])
  return { org, ctx, one, principal, postId, revisionId, scheduleId, title, slug, states }
}

function captureService(
  overrides: Partial<Pick<StoreTransaction, "listDue">> = {},
  events: TelemetryEvent[] = [],
  telemetry?: TelemetryPort,
) {
  const base = createPostgresStore({ pool: world.db.pool() })
  const store: Store = {
    transaction: work => base.transaction(tx => work(overrides.listDue ? { ...tx, listDue: overrides.listDue } : tx)),
  }
  const service = createScriptum({
    store, policy: world.policy, blocks, languages: ["en", "pt-BR", "es"],
    clock: { now: () => new Date(now) },
    telemetry: telemetry ?? { record: event => { events.push(event) } },
  })
  return { service, events }
}

const itemEvents = (events: TelemetryEvent[]) => events.filter(event => event.command === "runDuePublications.item")
const invocationEvents = (events: TelemetryEvent[]) => events.filter(event => event.command === "runDuePublications")

it("P20: legacy call keeps the four counters and emits item and invocation telemetry", async () => {
  await dueFixture({ offset: 1000, title: "Alpha", slug: "alpha" })
  await dueFixture({ offset: 2000, title: "Beta", slug: "beta" })
  now += 3000
  world.telemetry.length = 0
  const report = unwrap(await world.instances[0]!.runDuePublications({ limit: 10 }))
  expect(Object.keys(report).sort()).toEqual(["executed", "failed", "skipped", "unavailable"])
  expect(report).toEqual({ executed: 2, failed: 0, skipped: 0, unavailable: 0 })
  const items = itemEvents(world.telemetry)
  const invocations = invocationEvents(world.telemetry)
  expect(world.telemetry.map(event => event.command)).toEqual([
    "runDuePublications.item", "runDuePublications.item", "runDuePublications",
  ])
  expect(items).toHaveLength(2)
  expect(invocations).toHaveLength(1)
  expect(invocations[0]).toMatchObject({ command: "runDuePublications", outcome: "ok", policyAttempts: 0, packageVersion: version })
  expect(items.map(event => event.outcome)).toEqual(["ok", "ok"])
  for (const event of world.telemetry) {
    const isItem = event.command === "runDuePublications.item"
    expect(Object.keys(event).sort()).toEqual([...["command", "durationMs", "outcome", "packageVersion", "policyAttempts"], ...(isItem ? ["due"] : [])].sort())
    expect(event.durationMs).toBeGreaterThanOrEqual(0)
    expect(event.packageVersion).toBe(version)
    if (isItem) {
      expect(Object.keys(event.due!).sort()).toEqual(["result"])
      expect(event.due!.result).toBe(event.outcome === "ok" ? "executed" : "unavailable")
    }
  }
  for (const event of items) {
    expect(event.policyAttempts).toBeGreaterThanOrEqual(1)
    expect(event.policyAttempts).toBeLessThanOrEqual(3)
  }
})

it("P20: unexpected item error is contained, counted as unavailable and observed as internal_error", async () => {
  const a = await dueFixture({ offset: 1000, title: "Alpha", slug: "alpha" })
  const b = await dueFixture({ offset: 2000, title: "Beta", slug: "beta" })
  now += 3000
  world.telemetry.length = 0
  world.hooks["event.inserted"] = () => {
    delete world.hooks["event.inserted"]
    throw new TypeError("item bug")
  }
  const report = unwrap(await world.instances[0]!.runDuePublications({ limit: 2 }))
  expect(report).toEqual({ executed: 1, failed: 0, skipped: 0, unavailable: 1 })
  expect(await a.states()).toEqual([{ state: "scheduled", failure_code: null }])
  expect(await b.states()).toEqual([{ state: "executed", failure_code: null }])
  const items = itemEvents(world.telemetry)
  expect(items.map(event => event.outcome)).toEqual(["internal_error", "ok"])
  expect(items[0]).toMatchObject({ command: "runDuePublications.item", outcome: "internal_error", policyAttempts: 1 })
  expect(items[0]!.due).toEqual({ result: "internal_error" })
  expect(items[1]!.due).toEqual({ result: "executed" })
  expect(invocationEvents(world.telemetry)).toEqual([expect.objectContaining({ outcome: "ok" })])
})

it.each([
  ["40001", { code: "40001" }],
  ["40P01", { code: "40P01" }],
  ["08006", { code: "08006" }],
  ["53300", { code: "53300" }],
  ["57P01", { code: "57P01" }],
  ["ECONNREFUSED", { code: "ECONNREFUSED" }],
  ["ECONNRESET", { code: "ECONNRESET" }],
  ["ETIMEDOUT", { code: "ETIMEDOUT" }],
  ["cause 40P01", { cause: Object.assign(new Error("inner"), { code: "40P01" }) }],
])("P20: transient item error %s is unavailable and distinct from internal_error", async (_name, properties) => {
  const a = await dueFixture({ offset: 1000, title: "Alpha", slug: "alpha" })
  now += 2000
  world.telemetry.length = 0
  world.hooks["event.inserted"] = () => {
    delete world.hooks["event.inserted"]
    throw Object.assign(new Error("transient persistence failure"), properties)
  }
  const report = unwrap(await world.instances[0]!.runDuePublications({ limit: 1 }))
  expect(report).toEqual({ executed: 0, failed: 0, skipped: 0, unavailable: 1 })
  expect(await a.states()).toEqual([{ state: "scheduled", failure_code: null }])
  const item = itemEvents(world.telemetry)[0]
  expect(item).toMatchObject({ command: "runDuePublications.item", outcome: "unavailable", policyAttempts: 1 })
  expect(invocationEvents(world.telemetry)).toEqual([expect.objectContaining({ outcome: "ok" })])
})

it("P20: policy outage per item is unavailable with real policy attempts, not internal_error", async () => {
  const a = await dueFixture({ offset: 1000, title: "Alpha", slug: "alpha" })
  now += 2000
  world.telemetry.length = 0
  world.policy.failure = new Error("authority down")
  const report = unwrap(await world.instances[0]!.runDuePublications({ limit: 1 }))
  expect(report).toEqual({ executed: 0, failed: 0, skipped: 0, unavailable: 1 })
  expect(await a.states()).toEqual([{ state: "scheduled", failure_code: null }])
  expect(itemEvents(world.telemetry)[0]).toMatchObject({ outcome: "unavailable", policyAttempts: 1 })
})

it("P20: item telemetry policyAttempts counts real policy retries", async () => {
  const a = await dueFixture({ offset: 1000, title: "Alpha", slug: "alpha" })
  now += 2000
  world.telemetry.length = 0
  const one = world.instances[0]!
  world.hooks["authorized"] = async () => {
    delete world.hooks["authorized"]
    await one.advancePolicyVersion(a.org.id)
  }
  const report = unwrap(await one.runDuePublications({ limit: 1 }))
  expect(report.executed).toBe(1)
  expect(await a.states()).toEqual([{ state: "executed", failure_code: null }])
  expect(itemEvents(world.telemetry)[0]).toMatchObject({ outcome: "ok", policyAttempts: 2 })
})

it("P20: failed access_denied item telemetry keeps the terminal code distinct from internal_error", async () => {
  const a = await dueFixture({ offset: 1000, title: "Alpha", slug: "alpha" })
  await world.policy.revoke(a.org.id, a.principal, ["publication.publish"], ["en"])
  now += 2000
  world.telemetry.length = 0
  const report = unwrap(await world.instances[0]!.runDuePublications({ limit: 1 }))
  expect(report).toEqual({ executed: 0, failed: 1, skipped: 0, unavailable: 0 })
  expect(await a.states()).toEqual([{ state: "failed", failure_code: "access_denied" }])
  const item = itemEvents(world.telemetry)[0]
  expect(item).toMatchObject({ command: "runDuePublications.item", outcome: "access_denied", policyAttempts: 1 })
  expect(Object.keys(item!.due!).sort()).toEqual(["failureCode", "result"])
  expect(item!.due).toEqual({ result: "failed", failureCode: "access_denied" })
  expect(invocationEvents(world.telemetry)).toEqual([expect.objectContaining({ outcome: "ok" })])
})

it("P20: failed conflict item telemetry keeps the terminal code distinct from internal_error", async () => {
  const a = await dueFixture({ offset: 1000, title: "Alpha", slug: "alpha" })
  unwrap(await a.one.saveDraft(a.ctx, {
    postId: a.postId, language: "en", expectedRevisionId: a.revisionId, ...content("Changed", "changed"),
  }))
  now += 2000
  world.telemetry.length = 0
  const report = unwrap(await world.instances[0]!.runDuePublications({ limit: 1 }))
  expect(report).toEqual({ executed: 0, failed: 1, skipped: 0, unavailable: 0 })
  expect(await a.states()).toEqual([{ state: "failed", failure_code: "conflict" }])
  const item = itemEvents(world.telemetry)[0]
  expect(item).toMatchObject({ command: "runDuePublications.item", outcome: "conflict", policyAttempts: 1 })
  expect(Object.keys(item!.due!).sort()).toEqual(["failureCode", "result"])
  expect(item!.due).toEqual({ result: "failed", failureCode: "conflict" })
  expect(invocationEvents(world.telemetry)).toEqual([expect.objectContaining({ outcome: "ok" })])
})

it("P20: skipped item telemetry is ok and advances past a concurrently cancelled schedule", async () => {
  const a = await dueFixture({ offset: 1000, title: "Alpha", slug: "alpha" })
  now += 2000
  world.telemetry.length = 0
  world.hooks["authorized"] = async () => {
    delete world.hooks["authorized"]
    await world.db.fresh("UPDATE scriptum_schedules SET state='cancelled' WHERE organization_id=$1 AND id=$2", [a.org.id, a.scheduleId])
  }
  const report = unwrap(await world.instances[0]!.runDuePublications({ limit: 1 }))
  expect(report).toEqual({ executed: 0, failed: 0, skipped: 1, unavailable: 0 })
  expect(await a.states()).toEqual([{ state: "cancelled", failure_code: null }])
  const item = itemEvents(world.telemetry)[0]
  expect(item).toMatchObject({ command: "runDuePublications.item", outcome: "ok", policyAttempts: 1 })
  expect(invocationEvents(world.telemetry)).toEqual([expect.objectContaining({ outcome: "ok" })])
})

it("P20: Failure unavailable from an item is unavailable, not internal_error", async () => {
  const a = await dueFixture({ offset: 1000, title: "Alpha", slug: "alpha" })
  now += 2000
  world.telemetry.length = 0
  world.hooks["event.inserted"] = () => {
    delete world.hooks["event.inserted"]
    throw new Failure("unavailable", "item outage")
  }
  const report = unwrap(await world.instances[0]!.runDuePublications({ limit: 1 }))
  expect(report).toEqual({ executed: 0, failed: 0, skipped: 0, unavailable: 1 })
  expect(await a.states()).toEqual([{ state: "scheduled", failure_code: null }])
  expect(itemEvents(world.telemetry)[0]).toMatchObject({
    command: "runDuePublications.item", outcome: "unavailable", policyAttempts: 1,
  })
  expect(invocationEvents(world.telemetry)).toEqual([expect.objectContaining({ outcome: "ok" })])
})

it("P20: Failure unavailable from listing returns retryable unavailable with invocation telemetry", async () => {
  const events: TelemetryEvent[] = []
  const { service } = captureService({
    listDue: async () => { throw new Failure("unavailable", "listing outage") },
  }, events)
  const result = await service.runDuePublications({ limit: 5 })
  expect(result).toMatchObject({ ok: false, error: { code: "unavailable", retryable: true, message: "listing outage" } })
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({
    command: "runDuePublications", outcome: "unavailable", policyAttempts: 0, packageVersion: version,
  })
})

it("P20: invalid input emits one invocation event and never lists", async () => {
  let listed = 0
  const events: TelemetryEvent[] = []
  const { service } = captureService({ listDue: async () => { listed += 1; return [] } }, events)
  const result = await service.runDuePublications({ limit: 0 })
  expect(result).toMatchObject({ ok: false, error: { code: "invalid_input", retryable: false } })
  expect(listed).toBe(0)
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({ command: "runDuePublications", outcome: "invalid_input", policyAttempts: 0, packageVersion: version })
  expect(Object.keys(events[0]!).sort()).toEqual(["command", "durationMs", "outcome", "packageVersion", "policyAttempts"])
})

it.each(["40001", "40P01", "ECONNRESET"])("P20: listing transient %s returns retryable unavailable with invocation telemetry", async code => {
  const events: TelemetryEvent[] = []
  const { service } = captureService({
    listDue: async () => { throw Object.assign(new Error("listing failed"), { code }) },
  }, events)
  const result = await service.runDuePublications({ limit: 5 })
  expect(result).toMatchObject({ ok: false, error: { code: "unavailable", retryable: true } })
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({ command: "runDuePublications", outcome: "unavailable", policyAttempts: 0, packageVersion: version })
})

it("P20: unexpected listing error emits internal_error and is rethrown", async () => {
  const events: TelemetryEvent[] = []
  const { service } = captureService({
    listDue: async () => { throw new TypeError("listing bug") },
  }, events)
  await expect(service.runDuePublications({ limit: 5 })).rejects.toThrow("listing bug")
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({ command: "runDuePublications", outcome: "internal_error", policyAttempts: 0, packageVersion: version })
})

it("P20: telemetry failures are isolated and events carry no identifiers or content", async () => {
  const a = await dueFixture({ offset: 1000, title: "Segredo P20", slug: "segredo-p20" })
  const b = await dueFixture({ offset: 2000, title: "Segredo P20 B", slug: "segredo-p20-b" })
  now += 3000
  const events: TelemetryEvent[] = []
  const unhandled: unknown[] = []
  const listener = (reason: unknown) => { unhandled.push(reason) }
  process.on("unhandledRejection", listener)
  let calls = 0
  const telemetry: TelemetryPort = {
    record: event => {
      calls += 1
      events.push(event)
      if (calls === 1) throw new Error("sync telemetry down")
      if (calls === 2) return Promise.reject(new Error("async telemetry down"))
    },
  }
  const base = createPostgresStore({ pool: world.db.pool() })
  const service = createScriptum({
    store: base, policy: world.policy, blocks, languages: ["en", "pt-BR", "es"],
    clock: { now: () => new Date(now) }, telemetry,
  })
  try {
    const report = unwrap(await service.runDuePublications({ limit: 2 }))
    expect(report).toEqual({ executed: 2, failed: 0, skipped: 0, unavailable: 0 })
    expect(calls).toBe(3)
    expect(events).toHaveLength(3)
    await new Promise(done => setTimeout(done, 20))
    expect(unhandled).toEqual([])
    expect(await a.states()).toEqual([{ state: "executed", failure_code: null }])
    expect(await b.states()).toEqual([{ state: "executed", failure_code: null }])
    const serialized = JSON.stringify(events)
    for (const secret of [
      a.org.id, a.ctx.actor.id, a.postId, a.revisionId, a.scheduleId,
      b.org.id, b.postId, b.scheduleId, "Segredo", "segredo-p20",
    ]) expect(serialized).not.toContain(secret)
  } finally {
    process.off("unhandledRejection", listener)
  }
})

it("P20: public exports, legacy mocks and host-only MCP boundary remain unchanged", () => {
  expect(Object.keys(core).sort()).toEqual(["AGENTS_STORE", "AgentsCapabilityError", "AgentsRetentionRequiredError", "AgentsStoreRequiredError", "COMMUNITY_STORE", "CommunitySettingsError", "CommunityStoreRequiredError", "createRenderer", "createScriptum", "defineBlocks"])
  expect(Object.keys(postgres).sort()).toEqual(["createPostgresStore", "migrate", "migrationsDirectory"])
  expect(Object.keys(mcp).sort()).toEqual(["createAuthoringTools"])
  const legacyStore: Store = { transaction: async work => work({} as StoreTransaction) }
  const legacyTelemetry: TelemetryPort = { record: (_event: TelemetryEvent) => {} }
  const legacyPolicy: PolicyPort = { authorize: () => true }
  const legacyDue: Scriptum["runDuePublications"] = async ({ limit }) => ({
    ok: true, value: { executed: limit, failed: 0, skipped: 0, unavailable: 0 },
  })
  void legacyStore
  void legacyTelemetry
  void legacyPolicy
  void legacyDue
  const tools = createAuthoringTools(world.instances[0]!, { languages: ["en", "pt-BR", "es"] })
  expect(tools.length).toBeGreaterThan(0)
  expect(tools.some(tool => /due/i.test(tool.name))).toBe(false)
  for (const name of ["run_due_publications", "run_due_publications_detailed", "rotate_due_publications"]) {
    expect(tools.map(tool => tool.name)).not.toContain(name)
  }
})
