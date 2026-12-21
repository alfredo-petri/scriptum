import { afterAll, beforeAll, expect, it } from "vitest"
import type { Context, Result, Scriptum } from "../src/index.ts"
import { content, createWorld, organization, unwrap, type World } from "./support/world.ts"

let world: World
let service: Scriptum
beforeAll(async () => {
  world = await createWorld(1)
  service = world.instances[0]!
})
afterAll(async () => { await world?.close() })

const code = (result: Result<unknown>) => (result.ok ? "ok" : result.error.code)

async function publish(ctx: Context, postId: string, base: string | null, published: string | null, title: string, slug: string) {
  const { revisionId } = unwrap(await service.saveDraft(ctx, { postId, language: "pt-BR", expectedRevisionId: base, ...content(title, slug) }))
  const ref = { postId, language: "pt-BR", revisionId }
  unwrap(await service.submitForReview(ctx, ref))
  unwrap(await service.approve(ctx, ref))
  unwrap(await service.publish(ctx, { ...ref, expectedPublishedRevisionId: published }))
  return revisionId
}

async function post(ctx: Context) {
  return unwrap(await service.createPost(ctx, { language: "en", ...content("Source", `source-${crypto.randomUUID()}`) })).postId
}

it("H03: a post-level denial of publication.read cannot be bypassed through the slug", async () => {
  const org = organization(world)
  const secret = await post(org.editor)
  const open = await post(org.editor)
  await publish(org.editor, secret, null, null, "Segredo", "segredo")
  await publish(org.editor, open, null, null, "Aberto", "aberto")
  world.policy.denyPost(org.id, `actor:${org.editor.actor.id}`, "publication.read", secret)
  world.policy.requests.length = 0

  expect(code(await service.getPublished(org.editor, { slug: "segredo", language: "pt-BR" }))).toBe("not_found")
  expect(code(await service.getPublished(org.editor, { postId: secret, language: "pt-BR" }))).toBe("access_denied")
  expect(unwrap(await service.getPublished(org.editor, { slug: "aberto", language: "pt-BR" })).postId).toBe(open)
  const slugChecks = world.policy.requests.filter(request => request.action === "publication.read")
  expect(slugChecks.every(request => request.postId !== undefined)).toBe(true)
})

it("H03: a slug that moves to a denied post between decision and read is not served", async () => {
  const org = organization(world)
  const first = await post(org.editor)
  const second = await post(org.editor)
  const p1 = await publish(org.editor, first, null, null, "Filas", "filas")
  const { revisionId: s1 } = unwrap(await service.saveDraft(org.editor, {
    postId: second, language: "pt-BR", expectedRevisionId: null, ...content("Outra", "filas"),
  }))
  unwrap(await service.submitForReview(org.editor, { postId: second, language: "pt-BR", revisionId: s1 }))
  unwrap(await service.approve(org.editor, { postId: second, language: "pt-BR", revisionId: s1 }))
  world.policy.denyPost(org.id, `actor:${org.editor.actor.id}`, "publication.read", second)

  let moved = false
  world.hooks.authorized = async () => {
    if (moved) return
    moved = true
    // The first post leaves the slug and the second, unreadable, takes it.
    await publish(org.editor, first, p1, p1, "Filas 2", "filas-2")
    unwrap(await service.publish(org.editor, { postId: second, language: "pt-BR", revisionId: s1, expectedPublishedRevisionId: null }))
  }
  const read = await service.getPublished(org.editor, { slug: "filas", language: "pt-BR" })
  delete world.hooks.authorized
  expect(moved).toBe(true)
  expect(code(read)).toBe("not_found")
  expect(JSON.stringify(read)).not.toContain(second)
})
