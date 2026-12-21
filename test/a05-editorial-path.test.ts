import { afterAll, beforeAll, expect, it } from "vitest"
import type { Result, Scriptum } from "../src/index.ts"
import { agent, content, createWorld, organization, publishedPair, unwrap, type Organization, type World } from "./support/world.ts"

let world: World
let service: Scriptum
beforeAll(async () => {
  world = await createWorld(1)
  service = world.instances[0]!
})
afterAll(async () => { await world?.close() })

const usage = { inputTokens: 50, outputTokens: 60, costMicros: 300, durationMs: 400 }
const failed = (result: Result<unknown>) => (result.ok ? null : result.error.code)

async function snapshot(org: Organization) {
  return world.db.fresh(`
    SELECT (SELECT count(*)::int FROM scriptum_revisions WHERE organization_id = $1) AS revisions,
           (SELECT count(*)::int FROM scriptum_proposals WHERE organization_id = $1) AS proposals,
           (SELECT count(*)::int FROM scriptum_events WHERE organization_id = $1) AS events,
           (SELECT count(*)::int FROM scriptum_publication_history WHERE organization_id = $1) AS publications,
           (SELECT string_agg(state, ',' ORDER BY id) FROM scriptum_revisions WHERE organization_id = $1) AS states,
           (SELECT string_agg(status, ',') FROM scriptum_operations WHERE organization_id = $1) AS operations`, [org.id])
}

async function proposal(org: Organization, targetLanguage = "pt-BR") {
  const pair = await publishedPair(service, org)
  const base = targetLanguage === "pt-BR" ? pair.p1 : null
  const { operationId } = unwrap(await service.requestTranslation(org.editor, {
    postId: pair.postId, sourceLanguage: "en", sourceRevisionId: pair.e1, targetLanguage, targetBaseRevisionId: base, agent,
    limits: { maxOutputTokens: 100, maxCostMicros: 500, timeoutMs: 1_000 },
  }))
  return { ...pair, operationId }
}

it("A05: accepting creates only a draft; explicit review, approval and publication change only that language", async () => {
  const org = organization(world)
  const { postId, e1, p1, operationId } = await proposal(org)
  const { proposalId } = unwrap(await service.completeTranslation(org.executor, {
    operationId, result: content("Filas traduzidas", "filas"), usage,
  }))
  const { revisionId } = unwrap(await service.acceptProposal(org.editor, { proposalId }))
  const draft = unwrap(await service.getVariant(org.editor, { postId, language: "pt-BR" }))
  expect(draft).toMatchObject({ revisionId, state: "draft", publishedRevisionId: p1 })
  expect(unwrap(await service.getPublished(org.editor, { postId, language: "pt-BR" })).revisionId).toBe(p1)

  const ref = { postId, language: "pt-BR", revisionId }
  expect(failed(await service.publish(org.editor, { ...ref, expectedPublishedRevisionId: p1 }))).toBe("conflict")
  expect(failed(await service.approve(org.editor, ref))).toBe("conflict")
  expect(unwrap(await service.submitForReview(org.editor, ref)).state).toBe("review")
  expect(failed(await service.submitForReview(org.editor, ref))).toBe("conflict")
  expect(unwrap(await service.approve(org.editor, ref)).state).toBe("approved")
  unwrap(await service.publish(org.editor, { ...ref, expectedPublishedRevisionId: p1 }))
  expect(unwrap(await service.getPublished(org.editor, { slug: "filas", language: "pt-BR" }))).toMatchObject({
    postId, revisionId, title: "Filas traduzidas",
  })
  const english = unwrap(await service.getVariant(org.editor, { postId, language: "en" }))
  expect(english).toMatchObject({ revisionId: e1, state: "draft", publishedRevisionId: null })
  expect(await world.db.fresh(
    "SELECT from_state, to_state FROM scriptum_transitions WHERE organization_id = $1 AND revision_id = $2 ORDER BY id",
    [org.id, revisionId],
  )).toEqual([
    { from_state: null, to_state: "draft" },
    { from_state: "draft", to_state: "review" },
    { from_state: "review", to_state: "approved" },
    { from_state: "approved", to_state: "published" },
  ])
})

it("A05: rejecting records the decision without creating a revision", async () => {
  const org = organization(world)
  const { operationId } = await proposal(org)
  const { proposalId } = unwrap(await service.completeTranslation(org.executor, { operationId, result: content("X", "x"), usage }))
  const before = await snapshot(org)
  unwrap(await service.rejectProposal(org.editor, { proposalId }))
  expect((await snapshot(org))[0]).toMatchObject({ revisions: before[0]!.revisions })
  expect(unwrap(await service.getProposal(org.editor, { proposalId }))).toMatchObject({
    state: "rejected", decidedBy: org.editor.actor.id, acceptedRevisionId: null,
  })
  expect(failed(await service.acceptProposal(org.editor, { proposalId }))).toBe("conflict")
})

it("A05: invalid blocks, size limits, usage beyond the frozen limits and bad transitions have no effect", async () => {
  const org = organization(world)
  const { postId, e1, operationId } = await proposal(org, "es")
  const before = await snapshot(org)
  const script = { ...content("Bad", "bad"), document: { type: "doc", blocks: [{ type: "script", text: "alert(1)" }] } }
  const attempts: Result<unknown>[] = [
    await service.createPost(org.editor, { language: "en", ...script }),
    await service.saveDraft(org.editor, { postId, language: "en", expectedRevisionId: e1, ...script }),
    await service.saveDraft(org.editor, { postId, language: "en", expectedRevisionId: e1, ...content("x".repeat(301), "long") }),
    await service.saveDraft(org.editor, { postId, language: "en", expectedRevisionId: e1, ...content("Slug", "Not A Slug") }),
    await service.saveDraft(org.editor, {
      postId, language: "en", expectedRevisionId: e1, ...content("Huge", "huge", "y".repeat(600 * 1024)),
    }),
    await service.saveDraft(org.editor, { postId, language: "fr", expectedRevisionId: null, ...content("Files", "files") }),
    await service.completeTranslation(org.executor, { operationId, result: script, usage }),
    await service.completeTranslation(org.executor, { operationId, result: content("Colas", "colas"), usage: { ...usage, outputTokens: 101 } }),
    await service.completeTranslation(org.executor, { operationId, result: content("Colas", "colas"), usage: { ...usage, costMicros: 501 } }),
    await service.completeTranslation(org.executor, { operationId, result: content("Colas", "colas"), usage: { ...usage, durationMs: 1_001 } }),
    await service.requestTranslation(org.editor, {
      postId, sourceLanguage: "en", sourceRevisionId: e1, targetLanguage: "en", targetBaseRevisionId: e1, agent,
    }),
    await service.approve(org.editor, { postId, language: "en", revisionId: e1 }),
  ]
  expect(attempts.map(failed)).toEqual([...Array(11).fill("invalid_input"), "conflict"])
  expect(await snapshot(org)).toEqual(before)
})

it("A05: executors cannot take human decisions, even with editorial grants", async () => {
  const org = organization(world)
  const { postId, p1, operationId } = await proposal(org)
  const { proposalId } = unwrap(await service.completeTranslation(org.executor, { operationId, result: content("Y", "y"), usage }))
  world.policy.grant(org.id, `actor:${org.executor.actor.id}`, ["proposal.decide", "revision.approve", "publication.publish"], ["pt-BR"])
  const before = await snapshot(org)
  const agentOnly = { organizationId: org.id, actor: org.executor.actor }
  expect([
    failed(await service.acceptProposal(org.executor, { proposalId })),
    failed(await service.acceptProposal(agentOnly, { proposalId })),
    failed(await service.rejectProposal(agentOnly, { proposalId })),
    failed(await service.approve(agentOnly, { postId, language: "pt-BR", revisionId: p1 })),
    failed(await service.publish(agentOnly, { postId, language: "pt-BR", revisionId: p1, expectedPublishedRevisionId: p1 })),
    failed(await service.requestTranslation(org.executor, {
      postId, sourceLanguage: "en", sourceRevisionId: p1, targetLanguage: "es", targetBaseRevisionId: null, agent,
    })),
  ]).toEqual(Array(6).fill("access_denied"))
  // A human editor may not complete as an executor either.
  expect(failed(await service.completeTranslation(org.editor, { operationId, result: content("Z", "z"), usage }))).toBe("access_denied")
  expect(await snapshot(org)).toEqual(before)
})

it("A05: telemetry measures duration, policy attempts and usage without private content", async () => {
  const org = organization(world)
  world.telemetry.length = 0
  const { operationId } = await proposal(org)
  unwrap(await service.completeTranslation(org.executor, { operationId, result: content("Segredo editorial", "segredo"), usage }))
  await service.getPublished(org.editor, { slug: "nao-existe", language: "pt-BR" })
  const commands = world.telemetry.map(event => event.command)
  expect(commands).toEqual(expect.arrayContaining(["createPost", "saveDraft", "publish", "requestTranslation", "completeTranslation", "getPublished"]))
  for (const event of world.telemetry) {
    expect(Object.keys(event).sort()).toEqual(
      event.usage
        ? ["command", "durationMs", "outcome", "packageVersion", "policyAttempts", "usage"]
        : ["command", "durationMs", "outcome", "packageVersion", "policyAttempts"],
    )
    expect(event.durationMs).toBeGreaterThanOrEqual(0)
    expect(event.packageVersion).toMatch(/^\d+\.\d+\.\d+/)
  }
  expect(world.telemetry.find(event => event.command === "completeTranslation")).toMatchObject({ outcome: "ok", usage, policyAttempts: 1 })
  expect(world.telemetry.at(-1)).toMatchObject({ command: "getPublished", outcome: "not_found" })
  const serialized = JSON.stringify(world.telemetry)
  for (const secret of ["Segredo", "segredo", "Filas", "filas", "Queues", "nao-existe", org.id, org.editor.actor.id, org.executor.actor.id, agent.model]) {
    expect(serialized).not.toContain(secret)
  }
})
