import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import type { Context, JsonValue, Result, Scriptum } from "../src/index.ts"
import { createAuthoringTools, type AuthoringTool } from "../src/mcp/index.ts"
import { doc, image, paragraph, permissiveBlocks, referenceBlocks, text } from "./support/blocks.ts"
import { agent, createWorld, organization, unwrap, type Organization, type World } from "./support/world.ts"

const storage = new Map<string, { mimeType: string; bytes: number }>()
const media = { stat: ({ organizationId, key }: { organizationId: string; key: string }) => storage.get(`${organizationId}|${key}`) ?? null }
const languages = ["en", "pt-BR", "es"]

let world: World
let service: Scriptum
let tools: AuthoringTool[]
beforeAll(async () => {
  world = await createWorld(1, { content: referenceBlocks, blocks: permissiveBlocks, media })
  service = world.instances[0]!
  tools = createAuthoringTools(service, { languages })
})
afterAll(async () => { await world?.close() })

type Args = Record<string, unknown>
type Entry = (name: string, args: Args) => Promise<Result<unknown>>

const commands: Record<string, keyof Scriptum> = {
  create_post: "createPost", save_draft: "saveDraft", submit_for_review: "submitForReview", approve_revision: "approve",
  publish_revision: "publish", restore_revision: "restoreRevision", list_variants: "listVariants", compare_revisions: "compareRevisions",
  get_published: "getPublished", list_published: "listPublished", register_media: "registerMedia", get_media_usage: "getMediaUsage",
  create_term: "createTerm", move_term: "moveTerm", localize_term: "localizeTerm", archive_term: "archiveTerm", list_terms: "listTerms",
  get_variant: "getVariant", schedule_publication: "schedulePublication", cancel_schedule: "cancelSchedule",
  acknowledge_source: "acknowledgeSource", unpublish: "unpublish",
}

/** Editor screens call the service directly with the same command vocabulary. */
const ui = (ctx: Context): Entry => (name, args) =>
  (service[commands[name]!] as (ctx: Context, args: Args) => Promise<Result<unknown>>)(ctx, args)
/** MCP clients go through the exported tool definitions. */
const mcp = (ctx: Context, set: AuthoringTool[] = tools): Entry => (name, args) => set.find(tool => tool.name === name)!.call(ctx, args)

const outcome = (result: Result<unknown>) => (result.ok ? "ok" : result.error.code)
const fields = (title: string, slug: string, document: unknown) => ({ title, slug, excerpt: "", metadata: {}, document: document as JsonValue })
const link = (href: string) => doc(paragraph(text("x", [{ type: "link", attrs: { href } }])))

async function scenario(channel: (ctx: Context) => Entry, org: Organization) {
  world.policy.grant(org.id, `actor:${org.editor.actor.id}`, ["media.register", "media.read"], ["*"])
  storage.set(`${org.id}|img/hero`, { mimeType: "image/png", bytes: 1 })
  const editor = channel(org.editor)
  const executor = channel(org.executor)
  const outsider = channel({ organizationId: org.id, actor: { id: `outsider-${randomUUID()}`, kind: "human" } })
  const trace: Record<string, string> = {}
  const step = async <T = unknown>(name: string, result: Promise<Result<unknown>>) => {
    const value = await result
    trace[name] = outcome(value)
    return value as Result<T>
  }

  const grant = `actor:${org.editor.actor.id}`
  world.policy.grant(org.id, grant, ["taxonomy.manage", "taxonomy.read"], ["en"])
  const category = async (slug: string, parentId: string | null = null) => unwrap(await step<{ termId: string }>(slug,
    editor("create_term", { language: "en", kind: "category", name: slug, slug, parentId }))).termId
  const root = await category("root")
  await step("create.parent.language", editor("create_term", { language: "en", kind: "category", name: "denied", slug: "denied", parentId: root }))
  const termId = await category("loose")
  const move = { termId, parentId: root }
  await step("move.language", editor("move_term", move))
  world.policy.grant(org.id, grant, ["taxonomy.manage"], ["*"])
  const child = await category("child", root)
  const leaf = await category("leaf", child)
  const shelved = await category("shelved")
  await step("archive.parent", editor("archive_term", { termId: shelved }))
  await step("create.archivedParent", editor("create_term", { language: "en", kind: "category", name: "under", slug: "under", parentId: shelved }))
  await step("move.archivedParent", editor("move_term", { termId, parentId: shelved }))
  await step("move.agent", channel({ ...org.editor, actor: { ...org.editor.actor, kind: "agent" } })("move_term", move))
  await step("move.cycle", editor("move_term", { termId: root, parentId: child }))
  await step("move.deep", editor("move_term", { termId, parentId: leaf }))
  await step("move", editor("move_term", move))
  await step("localize", editor("localize_term", { termId, language: "en", name: "Moved", slug: "moved" }))
  await step("archive", editor("archive_term", { termId }))
  await step("terms", editor("list_terms", { language: "en" }))
  await step("media.denied", outsider("register_media", { key: "img/hero" }))
  await step("media.urlKey", editor("register_media", { key: "https://cdn.example.com/x.png" }))
  await step("media", editor("register_media", { key: "img/hero" }))
  await step("media.again", editor("register_media", { key: "img/hero" }))
  for (const href of ["//evil.example.com", "/\\evil.example.com", "javascript:alert(1)", "data:text/html,x", "https://example.com", "/en/queues", "#top", "mailto:a@example.com"]) {
    await step(`href ${href}`, editor("create_post", { language: "en", ...fields("L", `l-${trace[`href ${href}`] ?? randomUUID().slice(0, 8)}`, link(href)) }))
  }
  const seo = { title: "Queues", noindex: false, imageMediaKey: "img/hero" }
  const created = unwrap(await step<{ postId: string; revisionId: string }>("create", editor("create_post", {
    language: "en", ...fields("Queues", "queues", doc(image("img/hero", "Hero"))), seo,
  })))
  const { postId, revisionId: e1 } = created
  const ref = { postId, language: "en", revisionId: e1 }
  await step("submit", editor("submit_for_review", ref))
  await step("approve", editor("approve_revision", ref))
  world.policy.grant(org.id, grant, ["publication.schedule", "publication.unpublish"], ["en"])
  const scheduling = { ...ref, expectedPublishedRevisionId: null, publishAt: new Date(Date.now() + 86_400_000).toISOString() }
  await step("schedule.denied", outsider("schedule_publication", scheduling))
  const scheduled = unwrap(await step<{ scheduleId: string }>("schedule", editor("schedule_publication", scheduling)))
  await step("cancel", editor("cancel_schedule", scheduled))
  const { operationId } = unwrap(await service.requestTranslation(org.editor, { postId, sourceLanguage: "en", sourceRevisionId: e1, targetLanguage: "pt-BR", targetBaseRevisionId: null, agent }))
  const { proposalId } = unwrap(await service.completeTranslation(org.executor, { operationId, result: fields("Q", "q", doc(paragraph(text("Q")))), usage: { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 } }))
  const translation = unwrap(await service.acceptProposal(org.editor, { proposalId }))
  await step("publish", editor("publish_revision", { ...ref, expectedPublishedRevisionId: null }))
  const { revisionId: e2 } = unwrap(await step<{ revisionId: string }>("save", editor("save_draft", {
    postId, language: "en", expectedRevisionId: e1, ...fields("Queues 2", "queues", doc(paragraph(text("New")))),
  })))
  const ack = { postId, language: "pt-BR", sourceRevisionId: e2, expectedRevisionId: translation.revisionId }
  await step("ack.denied", executor("acknowledge_source", ack))
  await step("ack", editor("acknowledge_source", ack))
  await step("save.stale", editor("save_draft", { postId, language: "en", expectedRevisionId: e1, ...fields("Q", "queues", doc(paragraph(text("x")))) }))
  await step("compare", editor("compare_revisions", { postId, language: "en", fromRevisionId: e1, toRevisionId: e2 }))
  await step("compare.foreign", editor("compare_revisions", { postId, language: "en", fromRevisionId: e1, toRevisionId: randomUUID() }))
  await step("restore.conflict", editor("restore_revision", { postId, language: "en", revisionId: e1, expectedRevisionId: e1 }))
  await step("restore", editor("restore_revision", { postId, language: "en", revisionId: e1, expectedRevisionId: e2 }))
  await step("variants", editor("list_variants", { postId }))
  await step("variant", editor("get_variant", { postId, language: "en" }))
  await step("published.slug", editor("get_published", { slug: "queues", language: "en" }))
  await step("published.id", editor("get_published", { postId, language: "en" }))
  await step("published.list", editor("list_published", { language: "en", limit: 5 }))
  await step("published.badCursor", editor("list_published", { language: "en", cursor: "nope" }))
  await step("usage", editor("get_media_usage", { key: "img/hero" }))
  await step("usage.unknown", editor("get_media_usage", { key: "img/none" }))
  await step("restore.byOutsider", outsider("restore_revision", { postId, language: "en", revisionId: e1, expectedRevisionId: e2 }))
  for (const [name, args] of Object.entries({
    list_variants: { postId }, compare_revisions: { postId, language: "en", fromRevisionId: e1, toRevisionId: e2 },
    get_media_usage: { key: "img/hero" }, list_published: { language: "en" }, get_published: { slug: "queues", language: "en" },
    get_variant: { postId, language: "en" }, restore_revision: { postId, language: "en", revisionId: e1, expectedRevisionId: e2 },
  })) {
    await step(`delegated ${name}`, executor(name, args))
  }
  const withdraw = { postId, language: "en", expectedPublishedRevisionId: e1 }
  await step("withdraw.denied", outsider("unpublish", withdraw))
  await step("withdraw", editor("unpublish", withdraw))
  return trace
}

async function effects(org: Organization) {
  const [row] = await world.db.fresh(`
    SELECT (SELECT string_agg(language || ':' || state || ':' || document_format || ':' || coalesce(seo ->> 'title', '-'), ',' ORDER BY language, state, created_at) FROM scriptum_revisions WHERE organization_id = $1) AS revisions,
           (SELECT string_agg(type, ',' ORDER BY position) FROM scriptum_events WHERE organization_id = $1) AS events,
           (SELECT string_agg(key || ':' || mime_type, ',') FROM scriptum_media WHERE organization_id = $1) AS media,
           (SELECT count(*)::int FROM scriptum_revision_media WHERE organization_id = $1) AS links,
           (SELECT string_agg(language || ':' || slug, ',') FROM scriptum_publications WHERE organization_id = $1) AS publications`, [org.id])
  return row
}

it("C06: the editor and the exported MCP tools produce the same outcomes and effects", async () => {
  const viaUi = organization(world)
  const viaMcp = organization(world)
  const uiTrace = await scenario(ui, viaUi)
  const mcpTrace = await scenario(ctx => mcp(ctx), viaMcp)
  expect(mcpTrace).toEqual(uiTrace)
  expect(await effects(viaMcp)).toEqual(await effects(viaUi))
  expect(uiTrace).toMatchObject({
    "schedule.denied": "access_denied", schedule: "ok", cancel: "ok", "ack.denied": "access_denied", ack: "ok",
    "withdraw.denied": "access_denied", withdraw: "ok",
    "create.parent.language": "access_denied", "archive.parent": "ok", "create.archivedParent": "invalid_input", "move.archivedParent": "invalid_input",
    move: "ok", "move.language": "access_denied", "move.agent": "access_denied", "move.cycle": "invalid_input", "move.deep": "invalid_input",
    localize: "ok", archive: "ok", terms: "ok",
    "media.denied": "access_denied", "media.urlKey": "invalid_input", media: "ok", "media.again": "ok",
    "href //evil.example.com": "invalid_input", "href /\\evil.example.com": "invalid_input",
    "href javascript:alert(1)": "invalid_input", "href data:text/html,x": "invalid_input",
    "href https://example.com": "ok", "href /en/queues": "ok", "href #top": "ok", "href mailto:a@example.com": "ok",
    create: "ok", publish: "ok", save: "ok", "save.stale": "conflict", compare: "ok", "compare.foreign": "not_found",
    "restore.conflict": "conflict", restore: "ok", variants: "ok", "published.slug": "ok", "published.list": "ok",
    "published.badCursor": "invalid_input", usage: "ok", "usage.unknown": "not_found", "restore.byOutsider": "access_denied",
    "delegated list_variants": "access_denied", "delegated compare_revisions": "access_denied",
    "delegated get_media_usage": "access_denied", "delegated list_published": "access_denied",
    "delegated get_published": "access_denied", "delegated get_variant": "access_denied", "delegated restore_revision": "access_denied",
  })
})

it.each([["create_post", "seo"], ["move_term", "parentId"]])("C12: dropping an argument in %s breaks parity", async (name, key) => {
  const mutant = tools.map(tool => tool.name !== name ? tool : {
    ...tool, call: (ctx: Context, args: unknown) => { const { [key]: _ignored, ...rest } = args as Args; return tool.call(ctx, rest) },
  })
  const viaUi = organization(world)
  const viaMutant = organization(world)
  const uiTrace = await scenario(ui, viaUi)
  const mutantTrace = await scenario(ctx => mcp(ctx, mutant), viaMutant)
  expect({ trace: mutantTrace, effects: await effects(viaMutant) }).not.toEqual({ trace: uiTrace, effects: await effects(viaUi) })
})

it("C06: tool definitions are JSON objects for every context command and none for host-only calls", () => {
  const names = tools.map(tool => tool.name).sort()
  expect(names).toEqual([
    "schedule_publication", "cancel_schedule", "acknowledge_source", "unpublish",
    "create_term", "move_term", "localize_term", "archive_term", "list_terms",
    "accept_proposal", "approve_revision", "compare_revisions", "complete_translation", "create_post", "get_media_usage",
    "get_proposal", "get_published", "get_translation_job", "get_variant", "list_published", "list_variants",
    "publish_revision", "regenerate_translation", "register_media", "reject_proposal", "request_translation",
    "restore_revision", "save_draft", "submit_for_review",
  ].sort())
  for (const tool of tools) {
    expect(tool.inputSchema.type, tool.name).toBe("object")
    expect(() => JSON.parse(JSON.stringify(tool.inputSchema))).not.toThrow()
    expect(tool.annotations.readOnlyHint, tool.name).toBe(/^(get|list|compare)_/.test(tool.name))
  }
  expect(tools.find(tool => tool.name === "create_post")!.inputSchema).toMatchObject({
    required: expect.arrayContaining(["language", "title", "slug", "document"]),
    properties: { language: expect.any(Object), seo: expect.any(Object) },
  })
})
