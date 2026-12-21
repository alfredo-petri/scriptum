import { afterAll, beforeAll, expect, it } from "vitest"
import type { JsonValue, Result, Scriptum } from "../src/index.ts"
import { doc, image, paragraph, permissiveBlocks, referenceBlocks, text } from "./support/blocks.ts"
import { barrier, createWorld, organization, unwrap, type Organization, type World } from "./support/world.ts"

type Stat = { mimeType: string; bytes: number; width?: number; height?: number; url?: string }
const storage = new Map<string, Stat>()
let storageDown = false
let statCalls = 0
const media = {
  stat: async ({ organizationId, key }: { organizationId: string; key: string }) => {
    statCalls += 1
    if (storageDown) throw new Error("storage unreachable")
    return storage.get(`${organizationId}|${key}`) ?? null
  },
}

let world: World
let one: Scriptum
let two: Scriptum
beforeAll(async () => {
  world = await createWorld(2, { content: referenceBlocks, blocks: permissiveBlocks, media })
  ;[one, two] = world.instances as [Scriptum, Scriptum]
})
afterAll(async () => { await world?.close() })

const code = (result: Result<unknown>) => (result.ok ? "ok" : result.error.code)
const fields = (title: string, slug: string, document: unknown) =>
  ({ title, slug, excerpt: "", metadata: {}, document: document as JsonValue })

function withMedia(org: Organization) {
  world.policy.grant(org.id, `actor:${org.editor.actor.id}`, ["media.register", "media.read"], ["*"])
  return org
}

const footprint = (org: Organization) => world.db.fresh(`SELECT
  (SELECT count(*)::int FROM scriptum_posts WHERE organization_id = $1) AS posts,
  (SELECT count(*)::int FROM scriptum_revisions WHERE organization_id = $1) AS revisions,
  (SELECT count(*)::int FROM scriptum_media WHERE organization_id = $1) AS media,
  (SELECT count(*)::int FROM scriptum_revision_media WHERE organization_id = $1) AS links,
  (SELECT count(*)::int FROM scriptum_events WHERE organization_id = $1) AS events`, [org.id])

it("C02: documents reference only registered media of the same organization with an accepted type", async () => {
  const a = withMedia(organization(world))
  const b = withMedia(organization(world))
  storage.set(`${b.id}|img/other`, { mimeType: "image/png", bytes: 10 })
  unwrap(await one.registerMedia(b.editor, { key: "img/other" }))
  storage.set(`${a.id}|files/report`, { mimeType: "application/pdf", bytes: 10 })
  unwrap(await one.registerMedia(a.editor, { key: "files/report" }))
  const before = await footprint(a)

  const refused = [
    doc(image("img/unregistered", "Missing")),
    doc(image("img/other", "From another organization")),
    doc(image("files/report", "A PDF is not an image")),
    doc({ type: "image", attrs: { mediaKey: "files/report" } }),
  ]
  for (const document of refused) {
    expect(code(await one.createPost(a.editor, { language: "en", ...fields("Bad", "bad", document) }))).toBe("invalid_input")
  }
  expect(code(await one.createPost(a.editor, {
    language: "en", ...fields("Bad", "bad", doc(paragraph(text("x")))), seo: { noindex: false, imageMediaKey: "img/unregistered" },
  }))).toBe("invalid_input")
  expect(await footprint(a)).toEqual(before)
})

it("C02: registration asks the host storage once authorized, stores no URL and converges under concurrency", async () => {
  const org = withMedia(organization(world))
  const outsider = { organizationId: org.id, actor: { id: "outsider", kind: "human" as const } }
  storage.set(`${org.id}|img/hero`, { mimeType: "image/webp", bytes: 2048, width: 800, height: 600, url: "https://cdn.example.com/signed/hero" })

  statCalls = 0
  expect(code(await one.registerMedia(outsider, { key: "img/hero" }))).toBe("access_denied")
  expect(statCalls).toBe(0)
  expect(code(await one.registerMedia(org.editor, { key: "img/absent" }))).toBe("invalid_input")
  storageDown = true
  expect(await one.registerMedia(org.editor, { key: "img/hero" })).toMatchObject({ ok: false, error: { code: "unavailable", retryable: true } })
  storageDown = false
  expect(code(await one.registerMedia(org.editor, { key: "https://cdn.example.com/hero.png" }))).toBe("invalid_input")

  const together = barrier(2)
  world.hooks["policy.locked"] = async () => { await together() }
  const results = await Promise.all([one.registerMedia(org.editor, { key: "img/hero" }), two.registerMedia(org.editor, { key: "img/hero" })])
  delete world.hooks["policy.locked"]
  expect(results.map(result => unwrap(result).created).sort()).toEqual([false, true])
  expect(unwrap(results[0]!)).toMatchObject({ key: "img/hero", mimeType: "image/webp", bytes: 2048, width: 800, height: 600 })
  expect(await footprint(org)).toMatchObject([{ media: 1, events: 1 }])

  const dump = await world.db.fresh<{ row: string }>(`
    SELECT row_to_json(m)::text AS row FROM scriptum_media m WHERE organization_id = $1
    UNION ALL SELECT row_to_json(e)::text FROM scriptum_events e WHERE organization_id = $1`, [org.id])
  expect(JSON.stringify(dump)).not.toContain("cdn.example.com")
})

it("C02: media usage lists revisions and publications in readable languages only", async () => {
  const org = withMedia(organization(world))
  storage.set(`${org.id}|img/shared`, { mimeType: "image/png", bytes: 1 })
  unwrap(await one.registerMedia(org.editor, { key: "img/shared" }))
  const { postId, revisionId: e1 } = unwrap(await one.createPost(org.editor, {
    language: "en", ...fields("Queues", "queues", doc(image("img/shared", "Parcels"))),
  }))
  const ref = { postId, language: "en", revisionId: e1 }
  unwrap(await one.submitForReview(org.editor, ref))
  unwrap(await one.approve(org.editor, ref))
  unwrap(await one.publish(org.editor, { ...ref, expectedPublishedRevisionId: null }))
  const { revisionId: p1 } = unwrap(await one.saveDraft(org.editor, {
    postId, language: "pt-BR", expectedRevisionId: null, ...fields("Filas", "filas", doc(image("img/shared", "Pacotes"))),
  }))

  const usage = unwrap(await one.getMediaUsage(org.editor, { key: "img/shared" }))
  expect(usage.revisions.map(item => `${item.language}:${item.revisionId}`).sort()).toEqual([`en:${e1}`, `pt-BR:${p1}`].sort())
  expect(usage.publications).toEqual([{ postId, language: "en", revisionId: e1, slug: "queues" }])

  await world.policy.revoke(org.id, `actor:${org.editor.actor.id}`, ["revision.read"], ["pt-BR"])
  const narrowed = unwrap(await one.getMediaUsage(org.editor, { key: "img/shared" }))
  expect(narrowed.revisions.map(item => item.language)).toEqual(["en"])
  expect(JSON.stringify(narrowed)).not.toContain(p1)

  expect(code(await one.getMediaUsage(org.editor, { key: "img/unknown" }))).toBe("not_found")
  expect(code(await one.getMediaUsage(org.executor, { key: "img/shared" }))).toBe("access_denied")
  const other = withMedia(organization(world))
  expect(code(await one.getMediaUsage(other.editor, { key: "img/shared" }))).toBe("not_found")
})
