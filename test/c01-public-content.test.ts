import { afterAll, beforeAll, expect, it } from "vitest"
import type { JsonValue, Result, Scriptum } from "../src/index.ts"
import { codeBlock, doc, image, paragraph, permissiveBlocks, referenceBlocks, table, text } from "./support/blocks.ts"
import { createWorld, organization, unwrap, type World } from "./support/world.ts"

interface MediaInfo { mimeType: string; bytes: number; width?: number; height?: number }
const storage = new Map<string, MediaInfo>()
const media = { stat: ({ organizationId, key }: { organizationId: string; key: string }) => storage.get(`${organizationId}|${key}`) ?? null }

let world: World
let service: Scriptum
beforeAll(async () => {
  world = await createWorld(1, { content: referenceBlocks, blocks: permissiveBlocks, media })
  service = world.instances[0]!
})
afterAll(async () => { await world?.close() })

const code = (result: Result<unknown>) => (result.ok ? "ok" : result.error.code)
const fields = (title: string, slug: string, document: unknown) => ({ title, slug, excerpt: `${title} excerpt`, metadata: {}, document: document as JsonValue })

it("C01: only registered blocks are stored, and public reads serve the published revision per language", async () => {
  const org = organization(world)
  const editor = org.editor
  const footprint = () => world.db.fresh(`SELECT
      (SELECT count(*)::int FROM scriptum_posts WHERE organization_id = $1) AS posts,
      (SELECT count(*)::int FROM scriptum_revisions WHERE organization_id = $1) AS revisions,
      (SELECT count(*)::int FROM scriptum_events WHERE organization_id = $1) AS events`, [org.id])

  // 1. Unregistered or executable content is refused without effect. This is the first assertion on purpose.
  const refused = [
    doc({ type: "script", content: [text("alert(1)")] } as never),
    doc({ type: "html", attrs: { html: "<b>x</b>" } } as never),
    doc({ type: "demo", attrs: { demoId: "crypto-miner", version: "1", props: {} } }),
    doc(paragraph(text("click", [{ type: "link", attrs: { href: "javascript:alert(1)" } }]))),
    doc({ type: "image", attrs: { src: "https://cdn.example.com/hero.png", alt: "Hero" } }),
  ]
  for (const document of refused) {
    expect(code(await service.createPost(editor, { language: "en", ...fields("Bad", "bad", document) }))).toBe("invalid_input")
  }
  expect(await footprint()).toEqual([{ posts: 0, revisions: 0, events: 0 }])

  // 2. A published English original with media, code, a table and SEO; a Portuguese publication; a Spanish draft.
  world.policy.grant(org.id, `actor:${editor.actor.id}`, ["media.register", "media.read"], ["*"])
  storage.set(`${org.id}|img/hero`, { mimeType: "image/png", bytes: 52_000, width: 1200, height: 630 })
  unwrap(await service.registerMedia(editor, { key: "img/hero" }))
  const article = doc(
    { type: "heading", attrs: { level: 2 }, content: [text("Why queues")] },
    paragraph(text("Queues "), text("decouple", [{ type: "bold" }]), text(" work. "), text("Docs", [{ type: "link", attrs: { href: "https://example.com/docs" } }])),
    codeBlock("ts", "await queue.send(job)"),
    table([["Mode", "Latency"], ["sync", "high"], ["queued", "low"]]),
    image("img/hero", "A queue of parcels on a conveyor belt"),
  )
  const seo = { title: "Queues explained", description: "Why queues decouple work", noindex: false, imageMediaKey: "img/hero" }
  const { postId, revisionId: e1 } = unwrap(await service.createPost(editor, { language: "en", ...fields("Queues", "queues", article), seo }))
  const publish = async (language: string, revisionId: string, previous: string | null) => {
    const ref = { postId, language, revisionId }
    unwrap(await service.submitForReview(editor, ref))
    unwrap(await service.approve(editor, ref))
    unwrap(await service.publish(editor, { ...ref, expectedPublishedRevisionId: previous }))
  }
  await publish("en", e1, null)
  const { revisionId: p1 } = unwrap(await service.saveDraft(editor, {
    postId, language: "pt-BR", expectedRevisionId: null, ...fields("Filas", "filas", doc(paragraph(text("Filas desacoplam.")))),
  }))
  await publish("pt-BR", p1, null)
  unwrap(await service.saveDraft(editor, {
    postId, language: "es", expectedRevisionId: null, ...fields("Colas", "colas", doc(paragraph(text("Borrador")))),
  }))
  // A newer English draft must never leak into public reads.
  unwrap(await service.saveDraft(editor, {
    postId, language: "en", expectedRevisionId: e1, ...fields("Draft secret", "queues", doc(paragraph(text("Unreleased")))),
    seo: { title: "Draft SEO", noindex: true },
  }))

  // 3. Public reads per language.
  const published = unwrap(await service.getPublished(editor, { slug: "queues", language: "en" }))
  expect(published).toMatchObject({
    postId, language: "en", revisionId: e1, title: "Queues",
    seo: { title: "Queues explained", description: "Why queues decouple work", noindex: false, imageMediaKey: "img/hero" },
    mediaKeys: ["img/hero"],
    alternates: [{ language: "pt-BR", slug: "filas" }],
  })
  const page = unwrap(await service.listPublished(editor, { language: "en", limit: 10 }))
  expect(page.items).toHaveLength(1)
  expect(page.items[0]).toMatchObject({ postId, revisionId: e1, slug: "queues", title: "Queues", seo: { title: "Queues explained" } })
  for (const leaked of ["Draft secret", "Draft SEO", "Unreleased"]) {
    expect(JSON.stringify([published, page])).not.toContain(leaked)
  }

  // 4. The publication event is delivered once, and re-reading from the returned cursor adds nothing.
  const first = unwrap(await service.listEvents({ organizationId: org.id, after: null, limit: 100 }))
  const publications = first.events.filter(event => event.type === "publication.published" && event.data.revisionId === e1)
  expect(publications).toHaveLength(1)
  expect(publications[0]!.data).toMatchObject({ language: "en", slug: "queues", previousRevisionId: null })
  expect(unwrap(await service.listEvents({ organizationId: org.id, after: first.cursor, limit: 100 })).events).toEqual([])
})
