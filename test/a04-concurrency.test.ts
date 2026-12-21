import { afterAll, beforeAll, expect, it } from "vitest"
import type { Result, Scriptum } from "../src/index.ts"
import { agent, barrier, content, createWorld, organization, publishedPair, unwrap, type Organization, type World } from "./support/world.ts"

let world: World
let one: Scriptum
let two: Scriptum
beforeAll(async () => {
  world = await createWorld(2)
  ;[one, two] = world.instances as [Scriptum, Scriptum]
})
afterAll(async () => { await world?.close() })

const usage = { inputTokens: 10, outputTokens: 10, costMicros: 10, durationMs: 10 }
const failed = (result: Result<unknown>) => (result.ok ? null : result.error.code)

/** Pauses one instance at a checkpoint until `release` is called. */
function hold(instance: number, name: "authorized" | "policy.locked") {
  let release!: () => void
  let reached!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const arrived = new Promise<void>(resolve => { reached = resolve })
  world.hooks[name] = async index => {
    if (index !== instance) return
    reached()
    await gate
  }
  return { arrived, release: () => { delete world.hooks[name]; release() } }
}

async function pendingProposal(org: Organization) {
  const pair = await publishedPair(one, org)
  const { operationId } = unwrap(await one.requestTranslation(org.editor, {
    postId: pair.postId, sourceLanguage: "en", sourceRevisionId: pair.e1,
    targetLanguage: "pt-BR", targetBaseRevisionId: pair.p1, agent,
  }))
  const { proposalId } = unwrap(await one.completeTranslation(org.executor, {
    operationId, result: content("Filas (IA)", "filas"), usage,
  }))
  return { ...pair, proposalId }
}

const proposalState = async (org: Organization, proposalId: string) =>
  unwrap(await one.getProposal(org.editor, { proposalId })).state

it("A04: a new source or target revision after completion stales the pending proposal", async () => {
  for (const language of ["en", "pt-BR"] as const) {
    const org = organization(world)
    const { postId, e1, p1, proposalId } = await pendingProposal(org)
    expect(await proposalState(org, proposalId)).toBe("pending")
    unwrap(await one.saveDraft(org.editor, {
      postId, language, expectedRevisionId: language === "en" ? e1 : p1, ...content("Edit", "edit"),
    }))
    expect(await proposalState(org, proposalId)).toBe("stale")
    expect(await world.db.fresh(
      "SELECT data->>'proposalId' AS id FROM scriptum_events WHERE organization_id = $1 AND type = 'proposal.staled'", [org.id],
    )).toEqual([{ id: proposalId }])
  }
})

it("A04: racing the first target revision or the same base lets exactly one edit win", async () => {
  const org = organization(world)
  const { postId, e1 } = await publishedPair(one, org)
  for (const [language, expectedRevisionId] of [["es", null], ["en", e1]] as const) {
    const together = barrier(2)
    world.hooks["policy.locked"] = () => together()
    const results = await Promise.all([one, two].map((service, index) => service.saveDraft(org.editor, {
      postId, language, expectedRevisionId, ...content(`Edit ${index}`, `edit-${index}`),
    })))
    delete world.hooks["policy.locked"]
    expect(results.map(failed).sort()).toEqual(["conflict", null])
    const winner = results.find(result => result.ok)!
    expect(unwrap(await one.getVariant(org.editor, { postId, language })).revisionId)
      .toBe(unwrap(winner as Result<{ revisionId: string }>).revisionId)
  }
  expect(await world.db.fresh(
    "SELECT language, count(*)::int AS n FROM scriptum_revisions WHERE organization_id = $1 GROUP BY language ORDER BY language",
    [org.id],
  )).toEqual([{ language: "en", n: 2 }, { language: "es", n: 1 }, { language: "pt-BR", n: 1 }])
})

it("A04: a double acceptance creates a single draft", async () => {
  const org = organization(world)
  const { proposalId } = await pendingProposal(org)
  const together = barrier(2)
  world.hooks["policy.locked"] = () => together()
  const results = await Promise.all([one, two].map(service => service.acceptProposal(org.editor, { proposalId })))
  delete world.hooks["policy.locked"]
  expect(results.map(failed).sort()).toEqual(["conflict", null])
  expect(await world.db.fresh(
    "SELECT count(*)::int AS n FROM scriptum_revisions WHERE organization_id = $1 AND proposal_id = $2", [org.id, proposalId],
  )).toEqual([{ n: 1 }])
})

it("A04: accept versus edit, edit committed first, refuses the stale acceptance", async () => {
  const org = organization(world)
  const { postId, e1, proposalId } = await pendingProposal(org)
  const accepting = hold(0, "authorized")
  const accept = one.acceptProposal(org.editor, { proposalId })
  await accepting.arrived
  unwrap(await two.saveDraft(org.editor, { postId, language: "en", expectedRevisionId: e1, ...content("Queues 2", "queues") }))
  accepting.release()
  expect(failed(await accept)).toBe("stale")
  expect(await proposalState(org, proposalId)).toBe("stale")
})

it("A04: accept versus edit, accept committed first, refuses the edit on the old target base", async () => {
  const org = organization(world)
  const { postId, p1, proposalId } = await pendingProposal(org)
  const editing = hold(1, "authorized")
  const edit = two.saveDraft(org.editor, { postId, language: "pt-BR", expectedRevisionId: p1, ...content("Manual", "filas") })
  await editing.arrived
  const { revisionId } = unwrap(await one.acceptProposal(org.editor, { proposalId }))
  editing.release()
  expect(failed(await edit)).toBe("conflict")
  expect(unwrap(await one.getVariant(org.editor, { postId, language: "pt-BR" })).revisionId).toBe(revisionId)
})

it("A04: accept and edit inside the same instant serialize to one valid outcome", async () => {
  const org = organization(world)
  const { postId, p1, proposalId } = await pendingProposal(org)
  const together = barrier(2)
  world.hooks["policy.locked"] = () => together()
  const [accept, edit] = await Promise.all([
    one.acceptProposal(org.editor, { proposalId }),
    two.saveDraft(org.editor, { postId, language: "pt-BR", expectedRevisionId: p1, ...content("Manual", "filas") }),
  ])
  delete world.hooks["policy.locked"]
  const outcome = [failed(accept), failed(edit)]
  expect([["stale", null], [null, "conflict"]]).toContainEqual(outcome)
  expect(await proposalState(org, proposalId)).toBe(accept.ok ? "accepted" : "stale")
})

it("A04: concurrent publications of the same revision publish once", async () => {
  const org = organization(world)
  const { postId, p1 } = await publishedPair(one, org)
  const { revisionId } = unwrap(await one.saveDraft(org.editor, {
    postId, language: "pt-BR", expectedRevisionId: p1, ...content("Filas 2", "filas"),
  }))
  const ref = { postId, language: "pt-BR", revisionId }
  unwrap(await one.submitForReview(org.editor, ref))
  unwrap(await one.approve(org.editor, ref))
  const together = barrier(2)
  world.hooks["policy.locked"] = () => together()
  const results = await Promise.all([one, two].map(service =>
    service.publish(org.editor, { ...ref, expectedPublishedRevisionId: p1 })))
  delete world.hooks["policy.locked"]
  expect(results.map(failed).sort()).toEqual(["conflict", null])
  expect(await world.db.fresh(
    "SELECT revision_id, previous_revision_id FROM scriptum_publication_history WHERE organization_id = $1 ORDER BY id",
    [org.id],
  )).toEqual([{ revision_id: p1, previous_revision_id: null }, { revision_id: revisionId, previous_revision_id: p1 }])
})

it("A04: two posts in one organization and language cannot publish the same slug", async () => {
  const org = organization(world)
  await publishedPair(one, org)
  const { postId, revisionId: draft } = unwrap(await one.createPost(org.editor, { language: "en", ...content("Other", "other") }))
  const { revisionId } = unwrap(await one.saveDraft(org.editor, {
    postId, language: "pt-BR", expectedRevisionId: null, ...content("Outras filas", "filas"),
  }))
  const ref = { postId, language: "pt-BR", revisionId }
  unwrap(await one.submitForReview(org.editor, ref))
  unwrap(await one.approve(org.editor, ref))
  expect(failed(await one.publish(org.editor, { ...ref, expectedPublishedRevisionId: null }))).toBe("conflict")
  expect(failed(await one.getPublished(org.editor, { postId, language: "pt-BR" }))).toBe("not_found")
  expect(draft).toBeTruthy()
})

it("A04: after acceptance a source change marks the translation outdated without blocking it", async () => {
  const org = organization(world)
  const { postId, e1, proposalId } = await pendingProposal(org)
  const { revisionId } = unwrap(await one.acceptProposal(org.editor, { proposalId }))
  expect(unwrap(await one.getVariant(org.editor, { postId, language: "pt-BR" })).translation)
    .toEqual({ sourceLanguage: "en", sourceRevisionId: e1, currentSourceRevisionId: e1, outdated: false })
  const { revisionId: e2 } = unwrap(await one.saveDraft(org.editor, {
    postId, language: "en", expectedRevisionId: e1, ...content("Queues 2", "queues"),
  }))
  const variant = unwrap(await one.getVariant(org.editor, { postId, language: "pt-BR" }))
  expect(variant.translation).toEqual({ sourceLanguage: "en", sourceRevisionId: e1, currentSourceRevisionId: e2, outdated: true })
  const ref = { postId, language: "pt-BR", revisionId }
  unwrap(await one.submitForReview(org.editor, ref))
  unwrap(await one.approve(org.editor, ref))
  unwrap(await one.publish(org.editor, { ...ref, expectedPublishedRevisionId: variant.publishedRevisionId }))
  expect(unwrap(await one.getPublished(org.editor, { postId, language: "pt-BR" })).revisionId).toBe(revisionId)
  // The English variant still has no publication: no fallback appears.
  expect(failed(await one.getPublished(org.editor, { postId, language: "en" }))).toBe("not_found")
})
