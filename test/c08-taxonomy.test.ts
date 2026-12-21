import { afterAll, beforeAll, expect, it } from "vitest"
import type { Context, JsonValue, Result, Scriptum } from "../src/index.ts"
import { doc, paragraph, permissiveBlocks, referenceBlocks, text } from "./support/blocks.ts"
import { agent, createWorld, organization, unwrap, type Organization, type World } from "./support/world.ts"

let world: World
let service: Scriptum
beforeAll(async () => {
  world = await createWorld(2, { content: referenceBlocks, blocks: permissiveBlocks })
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
  expect(code(await service.moveTerm(org.editor, { termId: tag, parentId: null }))).toBe("invalid_input")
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

import { createScriptum } from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"

function configured(limits: { termDepth?: number; termTags?: number }) {
  return createScriptum({ store: createPostgresStore({ pool: world.db.pool() }), policy: world.policy,
    languages: ["en", "pt-BR"], content: referenceBlocks, blocks: permissiveBlocks, limits })
}
async function tagOf(org: Organization, slug: string) {
  return unwrap(await service.createTerm(org.editor, { language: "en", kind: "tag", name: slug, slug })).termId
}
async function listed(org: Organization, slug: string, tags: string[], categories: string[] = []) {
  const ref = unwrap(await service.createPost(org.editor, { language: "en", ...fields(slug, slug, { categories, tags }) }))
  await publish(org.editor, ref.postId, "en", ref.revisionId)
  return ref.postId
}

it("C08: exact kind, including intersected category and tag", async () => {
  const org = curator(organization(world))
  const tag = await tagOf(org, "tag")
  const { termId: category } = unwrap(await service.createTerm(org.editor, { language: "en", kind: "category", name: "C", slug: "c" }))
  const post = await listed(org, "both", [tag], [category])
  await listed(org, "single", [tag])
  for (const query of [{ category: tag }, { tag: category }, { category: tag, tag }, { category, tag: category }]) {
    expect.soft(unwrap(await service.listPublished(org.editor, { language: "en", ...query })).items).toEqual([])
  }
  expect(unwrap(await service.listPublished(org.editor, { language: "en", category, tag })).items.map(i => i.postId)).toEqual([post])
})

it("C08: a denied post contributes no exclusive terms but shared terms survive", async () => {
  const org = curator(organization(world))
  const shared = await tagOf(org, "shared")
  const hidden = await listed(org, "hidden", [shared, await tagOf(org, "secret")])
  await listed(org, "visible", [shared])
  world.policy.denyPost(org.id, `actor:${org.editor.actor.id}`, "publication.read", hidden)
  expect(unwrap(await service.listTerms(org.editor, { language: "en", scope: "public" })).map(t => t.slug)).toEqual(["shared"])
})

it("C08: a 0.3 cursor continues only the unfiltered listing", async () => {
  const org = curator(organization(world))
  const tag = await tagOf(org, "tag")
  const first = await listed(org, "first", [tag])
  await listed(org, "second", [tag])
  const page = unwrap(await service.listPublished(org.editor, { language: "en", limit: 1 }))
  const body = JSON.parse(Buffer.from(page.cursor!.slice(3), "base64url").toString())
  delete body.f
  const cursor = `c1.${Buffer.from(JSON.stringify(body)).toString("base64url")}`
  for (const filter of [{ tag }, { category: tag }]) {
    expect(code(await service.listPublished(org.editor, { language: "en", cursor, ...filter }))).toBe("invalid_input")
  }
  expect(unwrap(await service.listPublished(org.editor, { language: "en", cursor })).items.map(i => i.postId)).toEqual([first])
})

it("C08: archive owns the lock until commit; a racing assignment leaves no post, revision or event", async () => {
  const org = curator(organization(world))
  const tag = await tagOf(org, "race")
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  world.hooks["event.inserted"] = index => {
    if (index === 0) { entered.resolve(); return release.promise }
  }
  const archive = service.archiveTerm(org.editor, { termId: tag })
  await entered.promise
  const write = world.instances[1]!.createPost(org.editor, { language: "en", ...fields("X", "x", { tags: [tag] }) })
  try {
    await expect.poll(async () => world.db.fresh(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'`)).toHaveLength(1)
  } finally {
    release.resolve()
    delete world.hooks["event.inserted"]
  }
  unwrap(await archive)
  expect(code(await write)).toBe("invalid_input")
  for (const table of ["posts", "revisions", "revision_terms"]) expect(await world.db.fresh(`SELECT 1 FROM scriptum_${table} WHERE organization_id=$1`, [org.id])).toEqual([])
  expect(await world.db.fresh("SELECT type FROM scriptum_events WHERE organization_id=$1 ORDER BY position", [org.id])).toEqual([{ type: "term.localized" }, { type: "term.archived" }])
  expect(world.lockViolations).toEqual([])
})

it("C08: reduced assignment limits also apply to restore and acceptance", async () => {
  const org = curator(organization(world))
  const strict = configured({ termTags: 1 })
  const result = fields("X", "x", { tags: [await tagOf(org, "a"), await tagOf(org, "b")] })
  const { postId, revisionId } = unwrap(await service.createPost(org.editor, { language: "en", ...result }))
  const { operationId } = unwrap(await service.requestTranslation(org.editor, { postId, sourceLanguage: "en", sourceRevisionId: revisionId, targetLanguage: "pt-BR", targetBaseRevisionId: null, agent }))
  const { proposalId } = unwrap(await service.completeTranslation(org.executor, { operationId, result, usage: { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 } }))
  expect.soft(code(await strict.acceptProposal(org.editor, { proposalId }))).toBe("invalid_input")
  expect.soft(code(await strict.restoreRevision(org.editor, { postId, language: "en", revisionId, expectedRevisionId: revisionId }))).toBe("invalid_input")
  expect(await world.db.fresh("SELECT id FROM scriptum_revisions WHERE organization_id=$1", [org.id])).toEqual([{ id: revisionId }])
})

it("C08: absolute depth cap for creation and subtree moves even with termDepth 4", async () => {
  const org = curator(organization(world))
  const loose = configured({ termDepth: 4 })
  const create = (slug: string, parentId: string | null = null) => loose.createTerm(org.editor, { kind: "category", language: "en", slug, name: slug, parentId })
  const root = unwrap(await create("a")).termId
  const child = unwrap(await create("b", root)).termId
  const leaf = unwrap(await create("c", child)).termId
  const subtree = unwrap(await create("d")).termId
  unwrap(await create("e", subtree))
  expect.soft(code(await create("f", leaf))).toBe("invalid_input")
  expect(code(await loose.moveTerm(org.editor, { termId: subtree, parentId: child }))).toBe("invalid_input")
})

it("C08: 32 distinct valid tags fit but 33 do not", async () => {
  const org = curator(organization(world))
  const tags = []
  for (let i = 0; i < 33; i++) tags.push(await tagOf(org, `tag-${i}`))
  expect(code(await service.createPost(org.editor, { language: "en", ...fields("X", "x", { tags }) }))).toBe("invalid_input")
  unwrap(await service.createPost(org.editor, { language: "en", ...fields("X", "x", { tags: tags.slice(1) }) }))
})

it("C08: parents need the organization-wide grant, archived parents are refused and children stay", async () => {
  const org = organization(world)
  const principal = `actor:${org.editor.actor.id}`
  world.policy.grant(org.id, principal, ["taxonomy.manage", "taxonomy.read"], ["en"])
  const create = (slug: string, parentId: string | null = null) =>
    service.createTerm(org.editor, { kind: "category", language: "en", name: slug, slug, parentId })
  const root = unwrap(await create("root")).termId
  expect(code(await create("denied", root))).toBe("access_denied")
  world.policy.grant(org.id, principal, ["taxonomy.manage"], ["*"])
  const child = unwrap(await create("child", root)).termId
  const loose = unwrap(await create("loose")).termId
  unwrap(await service.archiveTerm(org.editor, { termId: root }))
  expect(code(await create("late", root))).toBe("invalid_input")
  expect(code(await service.moveTerm(org.editor, { termId: loose, parentId: root }))).toBe("invalid_input")
  const listed = unwrap(await service.listTerms(org.editor, { language: "en" }))
  expect(listed.find(term => term.termId === child)).toMatchObject({ parentId: root, archived: false })
  expect(await world.db.fresh("SELECT data FROM scriptum_events WHERE organization_id=$1 AND type='term.localized' ORDER BY position", [org.id])).toEqual([
    { data: { termId: root, kind: "category", language: "en", slug: "root", previousSlug: null, parentId: null } },
    { data: { termId: child, kind: "category", language: "en", slug: "child", previousSlug: null, parentId: root } },
    { data: { termId: loose, kind: "category", language: "en", slug: "loose", previousSlug: null, parentId: null } },
  ])
})

it("C08: term.moved carries the term and its new parent, including a move to the root", async () => {
  const org = curator(organization(world))
  const create = async (slug: string) => unwrap(await service.createTerm(org.editor, { kind: "category", language: "en", name: slug, slug })).termId
  const parent = await create("parent")
  const termId = await create("moving")
  unwrap(await service.moveTerm(org.editor, { termId, parentId: parent }))
  unwrap(await service.moveTerm(org.editor, { termId, parentId: null }))
  expect(await world.db.fresh("SELECT type, post_id, data FROM scriptum_events WHERE organization_id=$1 AND type='term.moved' ORDER BY position", [org.id])).toEqual([
    { type: "term.moved", post_id: null, data: { termId, parentId: parent } },
    { type: "term.moved", post_id: null, data: { termId, parentId: null } },
  ])
})
