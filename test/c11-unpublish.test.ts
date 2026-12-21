import { afterAll, beforeAll, expect, it } from "vitest"
import { content, createWorld, organization, publishedPair, unwrap, type World } from "./support/world.ts"

let world: World
beforeAll(async () => { world = await createWorld() })
afterAll(async () => { await world?.close() })

it("C11: withdrawing one publication frees its slug and records the removed revision exactly once", async () => {
  const service = world.instances[0]!
  const org = organization(world)
  const ctx = org.editor
  const { postId, e1, p1 } = await publishedPair(service, org)
  const publish = async (postId: string, language: string, revisionId: string) => {
    const ref = { postId, language, revisionId }
    unwrap(await service.submitForReview(ctx, ref))
    unwrap(await service.approve(ctx, ref))
    unwrap(await service.publish(ctx, { ...ref, expectedPublishedRevisionId: null }))
  }
  await publish(postId, "en", e1)
  const language = "pt-BR"
  const args = { postId, language, expectedPublishedRevisionId: p1 }
  expect(await service.unpublish(ctx, args)).toMatchObject({ error: { code: "access_denied" } })
  world.policy.grant(org.id, `actor:${ctx.actor.id}`, ["publication.unpublish"], [language])
  expect(await service.unpublish(ctx, { ...args, expectedPublishedRevisionId: e1 })).toMatchObject({ error: { code: "conflict" } })
  const responses = await Promise.all(world.instances.map(instance => instance.unpublish(ctx, args)))
  expect(responses.filter(r => r.ok)).toHaveLength(1)
  for (const lookup of [{ language, postId }, { language, slug: "filas" }]) {
    expect(await service.getPublished(ctx, lookup)).toMatchObject({ error: { code: "not_found" } })
  }
  expect(unwrap(await service.getPublished(ctx, { language: "en", postId }))).toMatchObject({ revisionId: e1, alternates: [] })
  expect(await world.db.fresh("SELECT action, revision_id FROM scriptum_publication_history WHERE post_id=$1 AND language=$2 ORDER BY id", [postId, language])).toEqual([
    { action: "publish", revision_id: p1 }, { action: "unpublish", revision_id: p1 },
  ])
  expect(await world.db.fresh("SELECT data FROM scriptum_events WHERE post_id=$1 AND type='publication.unpublished'", [postId])).toEqual([{ data: { revisionId: p1, slug: "filas", language } }])
  // The withdrawn revision stays published in its own history; republishing needs a new reviewed draft.
  expect(unwrap(await service.listVariants(ctx, { postId })).find(v => v.language === language)).toMatchObject({ revisionId: p1, state: "published", publishedRevisionId: null })
  expect(await service.publish(ctx, { postId, language, revisionId: p1, expectedPublishedRevisionId: null })).toMatchObject({ error: { code: "conflict" } })
  expect(await service.submitForReview(ctx, { postId, language, revisionId: p1 })).toMatchObject({ error: { code: "conflict" } })
  const replacement = unwrap(await service.createPost(ctx, { language, ...content("New", "filas") }))
  await publish(replacement.postId, language, replacement.revisionId)
})
