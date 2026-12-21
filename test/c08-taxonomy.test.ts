import { afterAll, beforeAll, expect, it } from "vitest"
import type { Context, JsonValue, Result, Scriptum } from "../src/index.ts"
import { doc, paragraph, permissiveBlocks, referenceBlocks, text } from "./support/blocks.ts"
import { createWorld, organization, unwrap, type Organization, type World } from "./support/world.ts"

let world: World
let service: Scriptum
beforeAll(async () => {
  world = await createWorld(1, { content: referenceBlocks, blocks: permissiveBlocks })
  service = world.instances[0]!
})
afterAll(async () => { await world?.close() })

const code = (result: Result<unknown>) => (result.ok ? "ok" : result.error.code)
const fields = (title: string, slug: string, terms?: { categories?: string[]; tags?: string[] }) => ({
  title, slug, excerpt: "", metadata: {}, document: doc(paragraph(text(title))) as JsonValue,
  ...(terms ? { terms: { categories: terms.categories ?? [], tags: terms.tags ?? [] } } : {}),
})

function curator(org: Organization) {
  world.policy.grant(org.id, `actor:${org.editor.actor.id}`, ["taxonomy.manage", "taxonomy.read"], ["en", "pt-BR", "es", "*"])
  return org
}

async function publish(ctx: Context, postId: string, language: string, revisionId: string, previous: string | null = null) {
  const ref = { postId, language, revisionId }
  unwrap(await service.submitForReview(ctx, ref))
  unwrap(await service.approve(ctx, ref))
  unwrap(await service.publish(ctx, { ...ref, expectedPublishedRevisionId: previous }))
}

it("C08: term slugs are unique per organization, kind and language, never across them", async () => {
  const a = curator(organization(world))
  const b = curator(organization(world))
  const { termId } = unwrap(await service.createTerm(a.editor, { kind: "category", language: "en", name: "Queues", slug: "queues" }))
  unwrap(await service.localizeTerm(a.editor, { termId, language: "pt-BR", name: "Filas", slug: "filas" }))
  // Same slug: another organization, another language and another kind are fine.
  unwrap(await service.createTerm(b.editor, { kind: "category", language: "en", name: "Queues", slug: "queues" }))
  unwrap(await service.createTerm(a.editor, { kind: "category", language: "es", name: "Queues", slug: "queues" }))
  unwrap(await service.createTerm(a.editor, { kind: "tag", language: "en", name: "queues", slug: "queues" }))
  expect(code(await service.createTerm(a.editor, { kind: "category", language: "en", name: "Other", slug: "queues" }))).toBe("conflict")
  const { termId: other } = unwrap(await service.createTerm(a.editor, { kind: "category", language: "pt-BR", name: "Outra", slug: "outra" }))
  expect(code(await service.localizeTerm(a.editor, { termId: other, language: "pt-BR", name: "Filas", slug: "filas" }))).toBe("conflict")
  expect(code(await service.localizeTerm(b.editor, { termId, language: "es", name: "Colas", slug: "colas" }))).toBe("not_found")
  expect(code(await service.createTerm(organization(world).editor, { kind: "tag", language: "en", name: "x", slug: "x" }))).toBe("access_denied")
})

it("C08: categories form a tree up to three levels and cycles are refused", async () => {
  const org = curator(organization(world))
  const make = async (slug: string, parentId?: string) =>
    unwrap(await service.createTerm(org.editor, { kind: "category", language: "en", name: slug, slug, ...(parentId ? { parentId } : {}) })).termId
  const root = await make("root")
  const child = await make("child", root)
  const grandchild = await make("grandchild", child)
  expect(code(await service.createTerm(org.editor, { kind: "category", language: "en", name: "deep", slug: "deep", parentId: grandchild }))).toBe("invalid_input")
  expect(code(await service.moveTerm(org.editor, { termId: root, parentId: grandchild }))).toBe("invalid_input")
  expect(code(await service.moveTerm(org.editor, { termId: root, parentId: root }))).toBe("invalid_input")
  const tag = unwrap(await service.createTerm(org.editor, { kind: "tag", language: "en", name: "t", slug: "t" })).termId
  expect(code(await service.createTerm(org.editor, { kind: "tag", language: "en", name: "u", slug: "u", parentId: tag }))).toBe("invalid_input")
  const loose = await make("loose")
  unwrap(await service.moveTerm(org.editor, { termId: loose, parentId: root }))
  unwrap(await service.moveTerm(org.editor, { termId: loose, parentId: null }))
})

it("C08: revisions carry their terms; archived terms cannot be assigned but old publications stay readable", async () => {
  const org = curator(organization(world))
  const { termId: category } = unwrap(await service.createTerm(org.editor, { kind: "category", language: "en", name: "Queues", slug: "queues" }))
  unwrap(await service.localizeTerm(org.editor, { termId: category, language: "pt-BR", name: "Filas", slug: "filas" }))
  const { termId: tag } = unwrap(await service.createTerm(org.editor, { kind: "tag", language: "en", name: "Kafka", slug: "kafka" }))
  const { postId, revisionId: e1 } = unwrap(await service.createPost(org.editor, { language: "en", ...fields("Queues", "queues", { categories: [category], tags: [tag] }) }))
  await publish(org.editor, postId, "en", e1)

  expect(unwrap(await service.getPublished(org.editor, { postId, language: "en" }))).toMatchObject({
    terms: { categories: [category], tags: [tag] },
    taxonomy: [{ termId: category, kind: "category", name: "Queues", slug: "queues" }, { termId: tag, kind: "tag", name: "Kafka", slug: "kafka" }],
  })
  expect(code(await service.createPost(org.editor, { language: "en", ...fields("Wrong kind", "w", { categories: [tag] }) }))).toBe("invalid_input")
  expect(code(await service.createPost(org.editor, { language: "en", ...fields("Too many", "m", { tags: Array.from({ length: 33 }, () => tag) }) }))).toBe("invalid_input")
  const foreign = curator(organization(world))
  const { termId: theirs } = unwrap(await service.createTerm(foreign.editor, { kind: "tag", language: "en", name: "x", slug: "x" }))
  expect(code(await service.createPost(org.editor, { language: "en", ...fields("Foreign", "f", { tags: [theirs] }) }))).toBe("invalid_input")

  unwrap(await service.archiveTerm(org.editor, { termId: tag }))
  expect(code(await service.saveDraft(org.editor, { postId, language: "en", expectedRevisionId: e1, ...fields("Q2", "queues", { tags: [tag] }) }))).toBe("invalid_input")
  expect(unwrap(await service.getPublished(org.editor, { postId, language: "en" })).terms).toEqual({ categories: [category], tags: [tag] })
  await expect(world.db.fresh("DELETE FROM scriptum_revision_terms WHERE organization_id = $1", [org.id])).rejects.toThrow(/immutable/)
})

it("C08: public listings show only terms used by publications in the language, and filter publications by term", async () => {
  const org = curator(organization(world))
  const { termId: used } = unwrap(await service.createTerm(org.editor, { kind: "category", language: "en", name: "Used", slug: "used" }))
  unwrap(await service.localizeTerm(org.editor, { termId: used, language: "pt-BR", name: "Usada", slug: "usada" }))
  const { termId: draftOnly } = unwrap(await service.createTerm(org.editor, { kind: "tag", language: "en", name: "Draft only", slug: "draft-only" }))
  const { termId: unused } = unwrap(await service.createTerm(org.editor, { kind: "tag", language: "en", name: "Unused", slug: "unused" }))
  const first = unwrap(await service.createPost(org.editor, { language: "en", ...fields("One", "one", { categories: [used] }) }))
  await publish(org.editor, first.postId, "en", first.revisionId)
  const second = unwrap(await service.createPost(org.editor, { language: "en", ...fields("Two", "two") }))
  await publish(org.editor, second.postId, "en", second.revisionId)
  unwrap(await service.saveDraft(org.editor, { postId: second.postId, language: "en", expectedRevisionId: second.revisionId, ...fields("Two", "two", { tags: [draftOnly] }) }))

  const editorial = unwrap(await service.listTerms(org.editor, { language: "en" }))
  expect(editorial.map(term => term.slug).sort()).toEqual(["draft-only", "unused", "used"])
  const visible = unwrap(await service.listTerms(org.editor, { language: "en", scope: "public" }))
  expect(visible).toEqual([{ termId: used, kind: "category", name: "Used", slug: "used", parentId: null }])
  expect(unwrap(await service.listTerms(org.editor, { language: "pt-BR", scope: "public" }))).toEqual([])
  expect(JSON.stringify(visible)).not.toContain(unused)

  const filtered = unwrap(await service.listPublished(org.editor, { language: "en", category: used }))
  expect(filtered.items.map(item => item.postId)).toEqual([first.postId])
  expect(unwrap(await service.listPublished(org.editor, { language: "en", tag: draftOnly })).items).toEqual([])
  expect(code(await service.listTerms(org.executor, { language: "en" }))).toBe("access_denied")
})
