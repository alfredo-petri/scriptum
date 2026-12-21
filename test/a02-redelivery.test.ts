import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import type { Context, Scriptum } from "../src/index.ts"
import { agent, barrier, content, createWorld, organization, publishedPair, unwrap, type Organization, type World } from "./support/world.ts"

let world: World
let one: Scriptum
let two: Scriptum
beforeAll(async () => {
  world = await createWorld(2)
  ;[one, two] = world.instances as [Scriptum, Scriptum]
})
afterAll(async () => { await world?.close() })

const usage = { inputTokens: 100, outputTokens: 120, costMicros: 700, durationMs: 900 }

async function requested(org: Organization) {
  const pair = await publishedPair(one, org)
  const { operationId } = unwrap(await one.requestTranslation(org.editor, {
    postId: pair.postId, sourceLanguage: "en", sourceRevisionId: pair.e1,
    targetLanguage: "pt-BR", targetBaseRevisionId: pair.p1, agent,
  }))
  return { ...pair, operationId }
}

async function durable(org: Organization) {
  const [counts] = await world.db.fresh<{ proposals: number; created: number; status: string }>(`
    SELECT (SELECT count(*)::int FROM scriptum_proposals WHERE organization_id = $1) AS proposals,
           (SELECT count(*)::int FROM scriptum_events WHERE organization_id = $1 AND type = 'proposal.created') AS created,
           (SELECT string_agg(status, ',') FROM scriptum_operations WHERE organization_id = $1) AS status`, [org.id])
  return counts
}

function secondExecutor(org: Organization): Context {
  const id = `executor-${randomUUID()}`
  const delegationId = `delegation-${randomUUID()}`
  for (const principal of [`executor:${id}`, `delegation:${delegationId}`]) {
    world.policy.grant(org.id, principal, ["source.read", "translation.complete"], ["en", "pt-BR"])
  }
  return { organizationId: org.id, actor: { id, kind: "agent" }, delegationId }
}

it("A02: a retry after an external failure completes the same operation once", async () => {
  const org = organization(world)
  const { operationId } = await requested(org)
  unwrap(await one.getTranslationJob(org.executor, { operationId }))
  // The provider call fails; the worker redelivers and reads the job again.
  const job = unwrap(await two.getTranslationJob(org.executor, { operationId }))
  expect(job.operationId).toBe(operationId)
  const done = unwrap(await two.completeTranslation(org.executor, { operationId, result: content("Filas", "filas"), usage }))
  expect(done).toMatchObject({ state: "pending", created: true })
  expect(await durable(org)).toEqual({ proposals: 1, created: 1, status: "completed" })
})

it("A02: a redelivery after a commit without response returns the first result", async () => {
  const org = organization(world)
  const { operationId } = await requested(org)
  const first = unwrap(await one.completeTranslation(org.executor, { operationId, result: content("Filas A", "filas-a"), usage }))
  const again = unwrap(await two.completeTranslation(org.executor, { operationId, result: content("Filas B", "filas-b"), usage }))
  expect(again).toEqual({ proposalId: first.proposalId, state: "pending", created: false, mediaKeys: [] })
  expect(unwrap(await one.getProposal(org.editor, { proposalId: first.proposalId })).result.title).toBe("Filas A")
  expect(await durable(org)).toEqual({ proposals: 1, created: 1, status: "completed" })
})

it("A02: two executors completing in parallel persist one proposal and one event", async () => {
  const org = organization(world)
  const other = secondExecutor(org)
  const { operationId } = await requested(org)
  const together = barrier(2)
  world.hooks["policy.locked"] = () => together()
  const results = await Promise.all([
    one.completeTranslation(org.executor, { operationId, result: content("Filas A", "filas-a"), usage }),
    two.completeTranslation(other, { operationId, result: content("Filas B", "filas-b"), usage: { ...usage, costMicros: 800 } }),
  ])
  delete world.hooks["policy.locked"]
  const [a, b] = results.map(unwrap)
  expect(a!.proposalId).toBe(b!.proposalId)
  expect([a!.created, b!.created].sort()).toEqual([false, true])
  expect(await durable(org)).toEqual({ proposals: 1, created: 1, status: "completed" })
})

it("A02: a failure between proposal and event persists neither, and the retry recovers", async () => {
  const org = organization(world)
  const { operationId } = await requested(org)
  world.hooks["proposal.inserted"] = () => { throw new Error("injected fault") }
  await expect(one.completeTranslation(org.executor, { operationId, result: content("Filas", "filas"), usage }))
    .rejects.toThrow("injected fault")
  delete world.hooks["proposal.inserted"]
  expect(await durable(org)).toEqual({ proposals: 0, created: 0, status: "requested" })
  const recovered = unwrap(await two.completeTranslation(org.executor, {
    operationId, result: content("Filas, outra resposta", "filas"), usage,
  }))
  expect(recovered).toMatchObject({ state: "pending", created: true })
  expect(await durable(org)).toEqual({ proposals: 1, created: 1, status: "completed" })
})
