import { afterAll, beforeAll, expect, it } from "vitest"
import type { Context, JsonValue, Result, Scriptum } from "../src/index.ts"
import { createAuthoringTools, type AuthoringTool } from "../src/mcp/index.ts"
import { doc, image, paragraph, permissiveBlocks, referenceBlocks, text } from "./support/blocks.ts"
import { agent, createWorld, organization, unwrap, type World } from "./support/world.ts"

const storage = new Map<string, { mimeType: string; bytes: number }>()
const media = { stat: ({ organizationId, key }: { organizationId: string; key: string }) => storage.get(`${organizationId}|${key}`) ?? null }

let world: World
let service: Scriptum
let tools: AuthoringTool[]
beforeAll(async () => {
  world = await createWorld(1, { content: referenceBlocks, blocks: permissiveBlocks, media })
  service = world.instances[0]!
  tools = createAuthoringTools(service, { languages: ["en", "pt-BR", "es"] })
})
afterAll(async () => { await world?.close() })

type Call = (ctx: Context, name: string, args: Record<string, unknown>) => Promise<Result<unknown>>
const methods: Record<string, keyof Scriptum> = {
  create_post: "createPost", save_draft: "saveDraft", restore_revision: "restoreRevision", accept_proposal: "acceptProposal",
  request_translation: "requestTranslation", complete_translation: "completeTranslation",
}
const viaUi: Call = (ctx, name, args) => (service[methods[name]!] as (ctx: Context, args: unknown) => Promise<Result<unknown>>)(ctx, args)
const viaMcp: Call = (ctx, name, args) => tools.find(tool => tool.name === name)!.call(ctx, args)
const fields = (title: string, slug: string, document: unknown) => ({ title, slug, excerpt: "", metadata: {}, document: document as JsonValue })
const usage = { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 }

it.each([["editor", viaUi], ["MCP", viaMcp]] as const)("R2: commands that create revisions return the media keys they use (%s)", async (_, call) => {
  const org = organization(world)
  world.policy.grant(org.id, `actor:${org.editor.actor.id}`, ["media.register"], ["*"])
  for (const key of ["img/a", "img/b", "img/social"]) {
    storage.set(`${org.id}|${key}`, { mimeType: "image/png", bytes: 1 })
    unwrap(await service.registerMedia(org.editor, { key }))
  }
  const created = unwrap(await call(org.editor, "create_post", {
    language: "en", ...fields("Q", "q", doc(image("img/b", "B"), image("img/a", "A"), image("img/b", "B again"))),
    seo: { noindex: false, imageMediaKey: "img/social" },
  })) as { postId: string; revisionId: string; mediaKeys: string[] }
  expect(created.mediaKeys).toEqual(["img/a", "img/b", "img/social"])
  const { postId, revisionId: e1 } = created

  const saved = unwrap(await call(org.editor, "save_draft", {
    postId, language: "en", expectedRevisionId: e1, ...fields("Q2", "q", doc(paragraph(text("no media")))),
  })) as { revisionId: string; mediaKeys: string[] }
  expect(saved.mediaKeys).toEqual([])

  const restored = unwrap(await call(org.editor, "restore_revision", { postId, language: "en", revisionId: e1, expectedRevisionId: saved.revisionId })) as { mediaKeys: string[] }
  expect(restored.mediaKeys).toEqual(["img/a", "img/b", "img/social"])

  const { operationId } = unwrap(await call(org.editor, "request_translation", {
    postId, sourceLanguage: "en", sourceRevisionId: (restored as unknown as { revisionId: string }).revisionId,
    targetLanguage: "pt-BR", targetBaseRevisionId: null, agent,
  })) as { operationId: string }
  const completed = unwrap(await call(org.executor, "complete_translation", {
    operationId, result: fields("F", "f", doc(image("img/a", "A em português"))), usage,
  })) as { proposalId: string; mediaKeys: string[] }
  expect(completed.mediaKeys).toEqual(["img/a"])
  const { proposalId } = completed
  // A redelivery returns the keys of the stored result, not of the new attempt.
  const again = unwrap(await call(org.executor, "complete_translation", {
    operationId, result: fields("F2", "f", doc(image("img/b", "B"))), usage,
  })) as { created: boolean; mediaKeys: string[] }
  expect(again).toMatchObject({ created: false, mediaKeys: ["img/a"] })
  expect((unwrap(await call(org.editor, "accept_proposal", { proposalId })) as { mediaKeys: string[] }).mediaKeys).toEqual(["img/a"])
})
