import { afterAll, beforeAll, expect, it } from "vitest"
import type { Result, Scriptum } from "../src/index.ts"
import { agent, content, createWorld, organization, publishedPair, unwrap, type Organization, type World } from "./support/world.ts"

let world: World
let one: Scriptum
let two: Scriptum
beforeAll(async () => {
  world = await createWorld(2)
  ;[one, two] = world.instances as [Scriptum, Scriptum]
})
afterAll(async () => { await world?.close() })

const usage = { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 }
const failed = (result: Result<unknown>) => (result.ok ? null : result.error.code)

const footprint = (org: Organization) => world.db.fresh(`
  SELECT (SELECT count(*)::int FROM scriptum_revisions WHERE organization_id = $1) AS revisions,
         (SELECT string_agg(state, ',' ORDER BY id) FROM scriptum_revisions WHERE organization_id = $1) AS states,
         (SELECT count(*)::int FROM scriptum_proposals WHERE organization_id = $1) AS proposals,
         (SELECT string_agg(state, ',') FROM scriptum_proposals WHERE organization_id = $1) AS proposal_states,
         (SELECT string_agg(status, ',') FROM scriptum_operations WHERE organization_id = $1) AS operations,
         (SELECT count(*)::int FROM scriptum_events WHERE organization_id = $1) AS events,
         (SELECT string_agg(revision_id::text, ',') FROM scriptum_publications WHERE organization_id = $1) AS publications`, [org.id])

function hold(instance: number, name: "authorized" | "policy.locked") {
  let release!: () => void
  let reached!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const arrived = new Promise<void>(resolve => { reached = resolve })
  world.hooks[name] = async index => {
    if (index !== instance) return
    delete world.hooks[name]
    reached()
    await gate
  }
  return { arrived, release }
}

async function approvedTarget(org: Organization) {
  const pair = await publishedPair(one, org)
  const { revisionId } = unwrap(await one.saveDraft(org.editor, {
    postId: pair.postId, language: "pt-BR", expectedRevisionId: pair.p1, ...content("Filas 2", "filas"),
  }))
  const ref = { postId: pair.postId, language: "pt-BR", revisionId }
  unwrap(await one.submitForReview(org.editor, ref))
  unwrap(await one.approve(org.editor, ref))
  return { ...pair, ref }
}

it("A06: two organizations share slugs without collision and never see each other's records", async () => {
  const a = organization(world)
  const b = organization(world)
  const left = await publishedPair(one, a)
  const right = await publishedPair(one, b)
  expect(unwrap(await one.getPublished(a.editor, { slug: "filas", language: "pt-BR" })).postId).toBe(left.postId)
  expect(unwrap(await one.getPublished(b.editor, { slug: "filas", language: "pt-BR" })).postId).toBe(right.postId)

  const { operationId } = unwrap(await one.requestTranslation(a.editor, {
    postId: left.postId, sourceLanguage: "en", sourceRevisionId: left.e1, targetLanguage: "es", targetBaseRevisionId: null, agent,
  }))
  const { proposalId } = unwrap(await one.completeTranslation(a.executor, { operationId, result: content("Colas", "colas"), usage }))
  const before = await footprint(a)
  const crossed: Result<unknown>[] = [
    await one.getPublished(b.editor, { postId: left.postId, language: "pt-BR" }),
    await one.getVariant(b.editor, { postId: left.postId, language: "en" }),
    await one.getProposal(b.editor, { proposalId }),
    await one.saveDraft(b.editor, { postId: left.postId, language: "en", expectedRevisionId: left.e1, ...content("X", "x") }),
    await one.submitForReview(b.editor, { postId: left.postId, language: "en", revisionId: left.e1 }),
    await one.publish(b.editor, { postId: left.postId, language: "pt-BR", revisionId: left.p1, expectedPublishedRevisionId: left.p1 }),
    await one.requestTranslation(b.editor, {
      postId: left.postId, sourceLanguage: "en", sourceRevisionId: left.e1, targetLanguage: "es", targetBaseRevisionId: null, agent,
    }),
    await one.regenerateTranslation(b.editor, { previousOperationId: operationId, intentId: "x", sourceRevisionId: left.e1, targetBaseRevisionId: null }),
    await one.getTranslationJob(b.executor, { operationId }),
    await one.completeTranslation(b.executor, { operationId, result: content("Y", "y"), usage }),
    await one.acceptProposal(b.editor, { proposalId }),
    await one.rejectProposal(b.editor, { proposalId }),
  ]
  expect(crossed.map(failed)).toEqual(Array(crossed.length).fill("not_found"))
  const leaked = JSON.stringify(crossed)
  for (const value of [left.postId, left.e1, left.p1, operationId, proposalId, a.id]) expect(leaked).not.toContain(value)
  expect(await footprint(a)).toEqual(before)
  expect(await world.db.fresh(
    "SELECT count(*)::int AS n FROM scriptum_events WHERE organization_id = $1 AND (post_id = $2 OR data::text LIKE '%' || $3 || '%')",
    [b.id, left.postId, proposalId],
  )).toEqual([{ n: 0 }])
})

it("A06: revocation before completion and before returning a deduplicated result denies without effect", async () => {
  const org = organization(world)
  const pair = await publishedPair(one, org)
  const request = {
    postId: pair.postId, sourceLanguage: "en", sourceRevisionId: pair.e1, targetLanguage: "pt-BR", targetBaseRevisionId: pair.p1, agent,
  }
  const { operationId } = unwrap(await one.requestTranslation(org.editor, request))
  await world.policy.revoke(org.id, `executor:${org.executor.actor.id}`, ["translation.complete"], ["pt-BR"])
  const before = await footprint(org)
  expect(failed(await two.completeTranslation(org.executor, { operationId, result: content("Z", "z"), usage }))).toBe("access_denied")
  expect(failed(await two.getTranslationJob(org.executor, { operationId }))).toBe("access_denied")
  await world.policy.revoke(org.id, `actor:${org.editor.actor.id}`, ["translation.request"], ["pt-BR"])
  const deduplicated = await two.requestTranslation(org.editor, request)
  expect(deduplicated).toEqual({ ok: false, error: expect.objectContaining({ code: "access_denied" }) })
  expect(JSON.stringify(deduplicated)).not.toContain(operationId)
  expect(await footprint(org)).toEqual(before)
})

it("A06: a revocation committed between decision and write forces a new decision and denies", async () => {
  const org = organization(world)
  const { ref, p1 } = await approvedTarget(org)
  const before = await footprint(org)
  world.telemetry.length = 0
  const paused = hold(0, "authorized")
  const publishing = one.publish(org.editor, { ...ref, expectedPublishedRevisionId: p1 })
  await paused.arrived
  await world.policy.revoke(org.id, `actor:${org.editor.actor.id}`, ["publication.publish"], ["pt-BR"])
  paused.release()
  expect(failed(await publishing)).toBe("access_denied")
  expect(await footprint(org)).toEqual(before)
  expect(world.telemetry.find(event => event.command === "publish")).toMatchObject({ outcome: "access_denied", policyAttempts: 2 })
})

it("A06: a write holding the policy version finishes first and the revocation waits for it", async () => {
  const org = organization(world)
  const { ref, p1 } = await approvedTarget(org)
  const paused = hold(0, "policy.locked")
  const publishing = one.publish(org.editor, { ...ref, expectedPublishedRevisionId: p1 })
  await paused.arrived
  let revoked = false
  const revoking = world.policy.revoke(org.id, `actor:${org.editor.actor.id}`, ["publication.publish"], ["pt-BR"])
    .then(() => { revoked = true })
  // Wait until PostgreSQL reports the revocation blocked on the shared lock held by the write.
  // Bounded on its own so a missing wait fails with a clear message, not a suite timeout (H14).
  const deadline = Date.now() + 10_000
  for (;;) {
    const [row] = await world.db.fresh<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%scriptum_policy_versions%'`)
    if (row!.n > 0) break
    if (Date.now() > deadline) throw new Error("The revocation never waited on the policy version held by the write")
  }
  expect(revoked).toBe(false)
  paused.release()
  unwrap(await publishing)
  await revoking
  expect(unwrap(await one.getPublished(org.editor, { postId: ref.postId, language: "pt-BR" })).revisionId).toBe(ref.revisionId)
  const { revisionId } = unwrap(await one.saveDraft(org.editor, {
    postId: ref.postId, language: "pt-BR", expectedRevisionId: ref.revisionId, ...content("Filas 3", "filas"),
  }))
  const next = { ...ref, revisionId }
  unwrap(await one.submitForReview(org.editor, next))
  unwrap(await one.approve(org.editor, next))
  expect(failed(await one.publish(org.editor, { ...next, expectedPublishedRevisionId: ref.revisionId }))).toBe("access_denied")
})

it("A06: without a valid decision the write fails safely", async () => {
  const org = organization(world)
  const { ref, p1 } = await approvedTarget(org)
  const before = await footprint(org)
  // The policy keeps changing on every attempt.
  world.hooks.authorized = () => one.advancePolicyVersion(org.id).then(() => undefined)
  const churn = await one.publish(org.editor, { ...ref, expectedPublishedRevisionId: p1 })
  delete world.hooks.authorized
  expect(churn).toMatchObject({ ok: false, error: { code: "unavailable", retryable: true } })
  // The host authority is unreachable.
  world.policy.failure = new Error("policy service down")
  const down = await one.publish(org.editor, { ...ref, expectedPublishedRevisionId: p1 })
  world.policy.failure = undefined
  expect(down).toMatchObject({ ok: false, error: { code: "unavailable", retryable: true } })
  expect(await footprint(org)).toEqual(before)
})
