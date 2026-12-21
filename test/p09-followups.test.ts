import { afterAll, beforeAll, expect, it, vi } from "vitest"
import { createScriptum, type JsonValue, type Store } from "../src/index.ts"
import * as comparison from "../src/core/compare.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import { doc, image, paragraph, permissiveBlocks, referenceBlocks, text } from "./support/blocks.ts"
import { agent, blocks, createWorld, organization, unwrap, type World } from "./support/world.ts"

let world: World
beforeAll(async () => { world = await createWorld(1, { content: referenceBlocks, blocks: permissiveBlocks,
  media: { stat: () => ({ mimeType: "image/PNG", bytes: 3 }) } }) })
afterAll(async () => { await world?.close() })
const fields = (document: unknown = doc(paragraph(text("T")))) => ({ title: "T", slug: "t", document: document as JsonValue, metadata: {}, excerpt: "" })
async function setup() {
  const org = organization(world)
  const ctx = org.editor
  const one = world.instances[0]!
  world.policy.grant(org.id, `actor:${ctx.actor.id}`, ["media.register"], ["*"])
  const media = unwrap(await one.registerMedia(ctx, { key: "a" }))
  const { postId, revisionId } = unwrap(await one.createPost(ctx, { language: "en", ...fields() }))
  const store = createPostgresStore({ pool: world.db.pool() })
  const options = { store, policy: world.policy, languages: ["en", "pt-BR"], blocks: permissiveBlocks }
  const proposal = async (result = fields()) => {
    const { operationId } = unwrap(await one.requestTranslation(ctx, { postId, sourceLanguage: "en", sourceRevisionId: revisionId, targetLanguage: "pt-BR", targetBaseRevisionId: null, agent }))
    const input = { operationId, result, usage: { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 } }
    return { input, ...unwrap(await one.completeTranslation(org.executor, input)) }
  }
  return { one, ctx, org, media, options, postId, revisionId, proposal }
}

it("P09: invalid stored blocks give outsiders no validation details", async () => {
  const { ctx, postId, revisionId, proposal, options } = await setup()
  const { proposalId } = await proposal()
  const strict = createScriptum({ ...options, blocks })
  const outsider = { ...ctx, actor: { ...ctx.actor, id: "outsider" } }
  for (const actor of [outsider, ctx]) {
    for (const result of [await strict.restoreRevision(actor, { postId, language: "en", revisionId, expectedRevisionId: revisionId }), await strict.acceptProposal(actor, { proposalId })]) {
      expect(result).toMatchObject({ error: { code: "invalid_input" } })
      if (!result.ok) expect.soft(Boolean(result.error.issues?.length)).toBe(actor === ctx)
    }
  }
})

it("P10: MIME casing is normalized when registering and matching legacy records", async () => {
  const { one, ctx, media } = await setup()
  expect.soft(media.mimeType).toBe("image/png")
  await world.db.fresh("UPDATE scriptum_media SET mime_type='IMAGE/PNG' WHERE organization_id=$1", [ctx.organizationId])
  unwrap(await one.createPost(ctx, { language: "en", ...fields(doc(image("a", "A"))) }))
})

it("P11: hosts can restrict SEO image types independently of block types", async () => {
  const { ctx, options } = await setup()
  const limited = createScriptum({ ...options, seoImageTypes: ["image/jpeg"] })
  expect(await limited.createPost(ctx, { language: "en", ...fields(), seo: { imageMediaKey: "a" } })).toMatchObject({ error: { code: "invalid_input" } })
})

it("P12: canonical paths reject control characters", async () => {
  const { one, ctx } = await setup()
  for (const canonicalPath of ["/a\u0001b", "/a\u007fb"]) {
    expect(await one.createPost(ctx, { language: "en", ...fields(), seo: { canonicalPath } })).toMatchObject({ error: { code: "invalid_input" } })
  }
})

it("P14: comparison runs after the policy transaction returns", async () => {
  const { options, ctx, postId, revisionId } = await setup()
  let active = false
  const store: Store = { async transaction(work) {
    active = true
    try { return await options.store.transaction(work) } finally { active = false }
  } }
  const compare = comparison.compareRevisions
  const spy = vi.spyOn(comparison, "compareRevisions").mockImplementation((a, b) => {
    expect(active).toBe(false)
    return compare(a, b)
  })
  try {
    unwrap(await createScriptum({ ...options, store }).compareRevisions(ctx, { postId, language: "en", fromRevisionId: revisionId, toRevisionId: revisionId }))
    expect(spy).toHaveBeenCalledOnce()
  } finally { spy.mockRestore() }
})

it("P15: redelivery uses the original proposal keys after the registry changes", async () => {
  const { org, options, proposal } = await setup()
  await world.db.fresh("UPDATE scriptum_media SET mime_type='image/png' WHERE organization_id=$1", [org.id])
  const { input } = await proposal(fields(doc(image("a", "A"))))
  const replay = unwrap(await createScriptum(options).completeTranslation(org.executor, input))
  expect(replay).toMatchObject({ created: false, mediaKeys: ["a"] })
})

it("P09: a policy outage while deciding on invalid stored content is unavailable and retryable", async () => {
  const { ctx, postId, revisionId, proposal, options } = await setup()
  const { proposalId } = await proposal()
  const strict = createScriptum({ ...options, blocks })
  world.policy.failure = new Error("authority down")
  try {
    for (const result of [await strict.restoreRevision(ctx, { postId, language: "en", revisionId, expectedRevisionId: revisionId }), await strict.acceptProposal(ctx, { proposalId })]) {
      expect(result).toMatchObject({ ok: false, error: { code: "unavailable", retryable: true } })
    }
  } finally { world.policy.failure = undefined }
})
