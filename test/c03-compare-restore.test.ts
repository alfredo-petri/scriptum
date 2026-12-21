import { afterAll, beforeAll, expect, it } from "vitest"
import type { JsonValue, Result, Scriptum } from "../src/index.ts"
import { codeBlock, doc, paragraph, permissiveBlocks, referenceBlocks, text } from "./support/blocks.ts"
import { agent, barrier, createWorld, organization, unwrap, type World } from "./support/world.ts"

let world: World
let one: Scriptum
let two: Scriptum
beforeAll(async () => {
  world = await createWorld(2, { content: referenceBlocks, blocks: permissiveBlocks })
  ;[one, two] = world.instances as [Scriptum, Scriptum]
})
afterAll(async () => { await world?.close() })

const code = (result: Result<unknown>) => (result.ok ? "ok" : result.error.code)
const fields = (title: string, slug: string, document: unknown) =>
  ({ title, slug, excerpt: `${title} excerpt`, metadata: {}, document: document as JsonValue })
const usage = { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 }

it("C03: variants list only readable languages, with state, publication and the outdated signal", async () => {
  const org = organization(world)
  const { postId, revisionId: e1 } = unwrap(await one.createPost(org.editor, { language: "en", ...fields("Queues", "queues", doc(paragraph(text("A")))) }))
  const ref = { postId, language: "en", revisionId: e1 }
  unwrap(await one.submitForReview(org.editor, ref))
  unwrap(await one.approve(org.editor, ref))
  unwrap(await one.publish(org.editor, { ...ref, expectedPublishedRevisionId: null }))
  const { operationId } = unwrap(await one.requestTranslation(org.editor, {
    postId, sourceLanguage: "en", sourceRevisionId: e1, targetLanguage: "pt-BR", targetBaseRevisionId: null, agent,
  }))
  const { proposalId } = unwrap(await one.completeTranslation(org.executor, { operationId, result: fields("Filas", "filas", doc(paragraph(text("A pt")))), usage }))
  const { revisionId: p1 } = unwrap(await one.acceptProposal(org.editor, { proposalId }))
  unwrap(await one.saveDraft(org.editor, { postId, language: "es", expectedRevisionId: null, ...fields("Colas", "colas", doc(paragraph(text("B")))) }))
  const { revisionId: e2 } = unwrap(await one.saveDraft(org.editor, { postId, language: "en", expectedRevisionId: e1, ...fields("Queues 2", "queues", doc(paragraph(text("A2")))) }))

  expect(unwrap(await one.listVariants(org.editor, { postId }))).toEqual([
    { language: "en", revisionId: e2, state: "draft", publishedRevisionId: e1, translation: null },
    { language: "es", revisionId: expect.any(String), state: "draft", publishedRevisionId: null, translation: null },
    {
      language: "pt-BR", revisionId: p1, state: "draft", publishedRevisionId: null,
      translation: { sourceLanguage: "en", sourceRevisionId: e1, currentSourceRevisionId: e2, outdated: true },
    },
  ])
  await world.policy.revoke(org.id, `actor:${org.editor.actor.id}`, ["revision.read"], ["es"])
  expect(unwrap(await one.listVariants(org.editor, { postId })).map(variant => variant.language)).toEqual(["en", "pt-BR"])
  expect(code(await one.listVariants(org.executor, { postId }))).toBe("access_denied")
  expect(code(await one.listVariants(organization(world).editor, { postId }))).toBe("not_found")
})

it("C03: comparing two revisions is deterministic, by field and by top-level block", async () => {
  const org = organization(world)
  const v1 = doc(paragraph(text("Intro")), codeBlock("ts", "a()"), paragraph(text("End")))
  const v2 = doc(paragraph(text("Intro")), paragraph(text("New")), paragraph(text("End")))
  const { postId, revisionId: r1 } = unwrap(await one.createPost(org.editor, { language: "en", ...fields("Queues", "queues", v1) }))
  const { revisionId: r2 } = unwrap(await one.saveDraft(org.editor, {
    postId, language: "en", expectedRevisionId: r1, ...fields("Queues and workers", "queues", v2), seo: { title: "Queues", noindex: true },
  }))
  const input = { postId, language: "en", fromRevisionId: r1, toRevisionId: r2 }
  const diff = unwrap(await one.compareRevisions(org.editor, input))
  expect(diff.fields).toEqual([
    { field: "title", from: "Queues", to: "Queues and workers" },
    { field: "excerpt", from: "Queues excerpt", to: "Queues and workers excerpt" },
    { field: "seo", from: { noindex: false }, to: { title: "Queues", noindex: true } },
  ])
  expect(diff.blocks.map(block => [block.change, block.fromIndex, block.toIndex])).toEqual([
    ["unchanged", 0, 0], ["removed", 1, null], ["added", null, 1], ["unchanged", 2, 2],
  ])
  expect(diff.blocks[1]).toMatchObject({ change: "removed", block: codeBlock("ts", "a()") })
  expect(unwrap(await two.compareRevisions(org.editor, input))).toEqual(diff)

  const other = unwrap(await one.createPost(org.editor, { language: "en", ...fields("Other", "other", v1) }))
  expect(code(await one.compareRevisions(org.editor, { ...input, toRevisionId: other.revisionId }))).toBe("not_found")
  expect(code(await one.compareRevisions(org.editor, { ...input, language: "pt-BR" }))).toBe("not_found")
  expect(code(await one.compareRevisions(organization(world).editor, input))).toBe("not_found")
  expect(code(await one.compareRevisions(org.executor, input))).toBe("access_denied")
})

it("C03: restoring creates a new draft from an older revision, without approval, and stales pending proposals", async () => {
  const org = organization(world)
  const { postId, revisionId: e1 } = unwrap(await one.createPost(org.editor, { language: "en", ...fields("Queues", "queues", doc(paragraph(text("Original")))) }))
  const ref = { postId, language: "en", revisionId: e1 }
  unwrap(await one.submitForReview(org.editor, ref))
  unwrap(await one.approve(org.editor, ref))
  unwrap(await one.publish(org.editor, { ...ref, expectedPublishedRevisionId: null }))
  const { revisionId: e2 } = unwrap(await one.saveDraft(org.editor, { postId, language: "en", expectedRevisionId: e1, ...fields("Broken", "queues", doc(paragraph(text("Oops")))) }))
  const { operationId } = unwrap(await one.requestTranslation(org.editor, {
    postId, sourceLanguage: "en", sourceRevisionId: e2, targetLanguage: "pt-BR", targetBaseRevisionId: null, agent,
  }))
  const { proposalId, state } = unwrap(await one.completeTranslation(org.executor, { operationId, result: fields("Quebrado", "quebrado", doc(paragraph(text("Ops")))), usage }))
  expect(state).toBe("pending")

  expect(code(await one.restoreRevision(org.editor, { postId, language: "en", revisionId: e1, expectedRevisionId: e1 }))).toBe("conflict")
  const { revisionId: e3 } = unwrap(await one.restoreRevision(org.editor, { postId, language: "en", revisionId: e1, expectedRevisionId: e2 }))
  const variant = unwrap(await one.getVariant(org.editor, { postId, language: "en" }))
  expect(variant).toMatchObject({ revisionId: e3, state: "draft", publishedRevisionId: e1, content: { title: "Queues", document: doc(paragraph(text("Original"))) } })
  expect(await world.db.fresh("SELECT parent_revision_id, restored_from_revision_id FROM scriptum_revisions WHERE organization_id = $1 AND id = $2", [org.id, e3]))
    .toEqual([{ parent_revision_id: e2, restored_from_revision_id: e1 }])
  expect(unwrap(await one.getProposal(org.editor, { proposalId })).state).toBe("stale")

  const other = organization(world)
  expect(code(await one.restoreRevision(other.editor, { postId, language: "en", revisionId: e1, expectedRevisionId: e3 }))).toBe("not_found")
  expect(code(await one.restoreRevision(org.editor, { postId, language: "pt-BR", revisionId: e1, expectedRevisionId: e3 }))).toBe("not_found")
  expect(code(await one.restoreRevision(org.executor, { postId, language: "en", revisionId: e1, expectedRevisionId: e3 }))).toBe("access_denied")
})

it("C03: a restore racing an edit on the same base lets exactly one win", async () => {
  const org = organization(world)
  const { postId, revisionId: base } = unwrap(await one.createPost(org.editor, { language: "en", ...fields("Queues", "queues", doc(paragraph(text("A")))) }))
  const { revisionId: head } = unwrap(await one.saveDraft(org.editor, { postId, language: "en", expectedRevisionId: base, ...fields("Queues 2", "queues", doc(paragraph(text("B")))) }))
  const together = barrier(2)
  world.hooks["policy.locked"] = async () => { await together() }
  const results = await Promise.all([
    one.restoreRevision(org.editor, { postId, language: "en", revisionId: base, expectedRevisionId: head }),
    two.saveDraft(org.editor, { postId, language: "en", expectedRevisionId: head, ...fields("Queues 3", "queues", doc(paragraph(text("C")))) }),
  ])
  delete world.hooks["policy.locked"]
  expect(results.map(code).sort()).toEqual(["conflict", "ok"])
  expect(await world.db.fresh("SELECT count(*)::int AS n FROM scriptum_revisions WHERE organization_id = $1", [org.id])).toEqual([{ n: 3 }])
})
