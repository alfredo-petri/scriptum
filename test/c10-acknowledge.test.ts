import { afterAll, beforeAll, expect, it } from "vitest"
import { doc, image, paragraph, permissiveBlocks, referenceBlocks, text } from "./support/blocks.ts"
import { agent, createWorld, organization, unwrap, type World } from "./support/world.ts"
import type { JsonValue } from "../src/index.ts"

let world: World
beforeAll(async () => { world = await createWorld(1, { content: referenceBlocks, blocks: permissiveBlocks }) })
afterAll(async () => { await world?.close() })

it("C10: acknowledge only the current pair and require approval again", async () => {
  const service = world.instances[0]!
  const org = organization(world)
  const ctx = org.editor
  world.policy.grant(org.id, `actor:${ctx.actor.id}`, ["taxonomy.manage"], ["en"])
  const { termId } = unwrap(await service.createTerm(ctx, { kind: "tag", language: "en", name: "T", slug: "t" }))
  const result = { title: "A", slug: "a", excerpt: "", metadata: {}, document: doc(paragraph(text("A"))) as JsonValue, terms: { categories: [], tags: [termId] } }
  const { postId, revisionId } = unwrap(await service.createPost(ctx, { language: "en", ...result }))
  const language = "pt-BR"
  const { operationId } = unwrap(await service.requestTranslation(ctx, { postId, sourceLanguage: "en", sourceRevisionId: revisionId, targetLanguage: language, targetBaseRevisionId: null, agent }))
  const usage = { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 }
  expect(await service.completeTranslation(org.executor, { operationId, usage, result: { ...result, document: doc(image("missing", "M")) as JsonValue } })).toMatchObject({ error: { code: "invalid_input" } })
  const { proposalId } = unwrap(await service.completeTranslation(org.executor, { operationId, result, usage }))
  expect.soft(world.lockViolations).toEqual([])
  const { revisionId: expectedRevisionId } = unwrap(await service.acceptProposal(ctx, { proposalId }))
  const ref = { postId, language, revisionId: expectedRevisionId }
  unwrap(await service.submitForReview(ctx, ref))
  unwrap(await service.approve(ctx, ref))
  unwrap(await service.publish(ctx, { ...ref, expectedPublishedRevisionId: null }))
  const { revisionId: sourceRevisionId } = unwrap(await service.saveDraft(ctx, { postId, language: "en", expectedRevisionId: revisionId, ...result }))
  const current = async () => unwrap(await service.listVariants(ctx, { postId })).find(v => v.language === language)
  expect((await current())?.translation?.outdated).toBe(true)
  const args = { postId, language, expectedRevisionId, sourceRevisionId }
  expect(await service.acknowledgeSource(ctx, { ...args, sourceRevisionId: revisionId })).toMatchObject({ error: { code: "conflict" } })
  const draft = unwrap(await service.acknowledgeSource(ctx, args))
  expect(await current()).toMatchObject({ revisionId: draft.revisionId, state: "draft", publishedRevisionId: expectedRevisionId, translation: { outdated: false, sourceRevisionId } })
  expect(unwrap(await service.getVariant(ctx, { postId, language })).content).toMatchObject(result)
  expect(await service.publish(ctx, { postId, language, revisionId: draft.revisionId, expectedPublishedRevisionId: expectedRevisionId })).toMatchObject({ error: { code: "conflict" } })
  expect(await service.acknowledgeSource(ctx, args)).toMatchObject({ error: { code: "conflict" } })
})
