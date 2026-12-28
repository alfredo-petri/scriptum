import { copyFileSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, expect, it } from "vitest"
import { createScriptum, type JsonValue, type Result, type Scriptum } from "../src/index.ts"
import { createPostgresStore, migrate, migrationsDirectory } from "../src/postgres/index.ts"
import { codeBlock, doc, image, paragraph, permissiveBlocks, referenceBlocks, table, text } from "./support/blocks.ts"
import { createTestDatabase } from "./support/database.ts"
import { HostPolicy } from "./support/policy.ts"
import { createWorld, organization, unwrap, type World } from "./support/world.ts"

const storage = new Map<string, { mimeType: string; bytes: number }>()
const media = { stat: ({ organizationId, key }: { organizationId: string; key: string }) => storage.get(`${organizationId}|${key}`) ?? null }

let world: World
let service: Scriptum
beforeAll(async () => {
  world = await createWorld(1, { content: referenceBlocks, blocks: permissiveBlocks, media })
  service = world.instances[0]!
})
afterAll(async () => { await world?.close() })
const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const step of cleanup.splice(0)) await step() })

const code = (result: Result<unknown>) => (result.ok ? "ok" : result.error.code)
const fields = (title: string, slug: string, document: unknown) =>
  ({ title, slug, excerpt: "", metadata: {}, document: document as JsonValue })

it("C04: every reference block is accepted and stored as tiptap@1", async () => {
  const org = organization(world)
  world.policy.grant(org.id, `actor:${org.editor.actor.id}`, ["media.register"], ["*"])
  storage.set(`${org.id}|img/a`, { mimeType: "image/avif", bytes: 1 })
  unwrap(await service.registerMedia(org.editor, { key: "img/a" }))
  const full = doc(
    { type: "heading", attrs: { level: 1 }, content: [text("Title")] },
    paragraph(text("a "), text("b", [{ type: "bold" }, { type: "italic" }]), { type: "hardBreak" } as never, text("c", [{ type: "code" }]),
      text("d", [{ type: "link", attrs: { href: "/en/queues" } }]), text("e", [{ type: "link", attrs: { href: "#top" } }]),
      text("f", [{ type: "link", attrs: { href: "mailto:team@example.com" } }])),
    { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("one")), { type: "orderedList", attrs: { start: 3 }, content: [{ type: "listItem", content: [paragraph(text("nested"))] }] }] }] },
    { type: "blockquote", content: [paragraph(text("quote"))] },
    { type: "horizontalRule" },
    codeBlock("sql", "SELECT 1"),
    table([["h1", "h2"], ["c1", "c2"]]),
    { type: "diagram", attrs: { syntax: "mermaid", source: "graph TD; A-->B" } },
    image("img/a", "Alt"),
    { type: "image", attrs: { mediaKey: "img/a", decorative: true } },
    { type: "demo", attrs: { demoId: "queue-simulator", version: "1", props: { workers: 2 } } },
  )
  const { revisionId } = unwrap(await service.createPost(org.editor, { language: "en", ...fields("Full", "full", full) }))
  expect(await world.db.fresh("SELECT document_format FROM scriptum_revisions WHERE organization_id = $1 AND id = $2", [org.id, revisionId]))
    .toEqual([{ document_format: "tiptap@1" }])
})

it("C04: limits on depth, nodes, tables, code and diagrams refuse without effect", async () => {
  const org = organization(world)
  let nested: unknown = paragraph(text("deep"))
  for (let level = 0; level < 9; level++) nested = { type: "bulletList", content: [{ type: "listItem", content: [nested] }] }
  const big = "x".repeat(64 * 1024 + 1)
  const cases: Record<string, unknown> = {
    depth: doc(nested as never),
    nodes: doc(...Array.from({ length: 2_600 }, () => paragraph(text("n")))),
    rows: doc(table(Array.from({ length: 201 }, () => ["c"]))),
    columns: doc(table([Array.from({ length: 21 }, () => "c")])),
    code: doc(codeBlock("ts", big)),
    diagram: doc({ type: "diagram", attrs: { syntax: "mermaid", source: big } }),
    codeLanguage: doc(codeBlock("cobol", "x")),
    demoVersion: doc({ type: "demo", attrs: { demoId: "queue-simulator", version: "2", props: { workers: 1 } } }),
    demoProps: doc({ type: "demo", attrs: { demoId: "queue-simulator", version: "1", props: { workers: 99 } } }),
    protocolRelative: doc(paragraph(text("x", [{ type: "link", attrs: { href: "//evil.example.com" } }]))),
    backslash: doc(paragraph(text("x", [{ type: "link", attrs: { href: "/\\evil.example.com" } }]))),
    dataUrl: doc(paragraph(text("x", [{ type: "link", attrs: { href: "data:text/html,x" } }]))),
    linkTarget: doc(paragraph(text("x", [{ type: "link", attrs: { href: "https://example.com", target: "_blank" } }]))),
    missingAlt: doc({ type: "image", attrs: { mediaKey: "img/a" } }),
  }
  const outcomes = Object.fromEntries(await Promise.all(Object.entries(cases).map(async ([name, document]) =>
    [name, code(await service.createPost(org.editor, { language: "en", ...fields("Bad", "bad", document) }))])))
  expect(outcomes).toEqual(Object.fromEntries(Object.keys(cases).map(name => [name, "invalid_input"])))
  expect(await world.db.fresh("SELECT count(*)::int AS n FROM scriptum_posts WHERE organization_id = $1", [org.id])).toEqual([{ n: 0 }])
})

it("C04: a registry that cannot be enforced fails at start-up, and any href follows the link rules", async () => {
  const base = { store: createPostgresStore({ pool: world.db.pool() }), policy: world.policy, languages: ["en"] }
  expect(() => createScriptum({ ...base, content: { nodes: { doc: { content: ["paragraph"] }, paragraph: { content: ["text"], marks: ["link"] } }, marks: { link: {} } } }))
    .toThrow(/capability "link"/)
  expect(() => createScriptum({ ...base, content: { nodes: { doc: { content: ["missing"] } } } })).toThrow(/unknown child/)
  expect(() => createScriptum(base)).toThrow(/block registry/)

  const { z } = await import("zod")
  const custom = createScriptum({ ...base, content: {
    nodes: { doc: { content: ["paragraph"] }, paragraph: { content: ["text"], marks: ["cite"] } },
    marks: { cite: { attrs: z.object({ href: z.string() }).strict() } },
  } })
  const org = organization(world)
  const cited = (href: string) => doc(paragraph(text("x", [{ type: "cite", attrs: { href } }])))
  expect(code(await custom.createPost(org.editor, { language: "en", ...fields("Bad", "bad", cited("javascript:alert(1)")) }))).toBe("invalid_input")
  expect(code(await custom.createPost(org.editor, { language: "en", ...fields("Good", "good", cited("https://example.com")) }))).toBe("ok")
})

it("C04: revision content, format, SEO and media links are immutable in the database", async () => {
  const org = organization(world)
  world.policy.grant(org.id, `actor:${org.editor.actor.id}`, ["media.register"], ["*"])
  storage.set(`${org.id}|img/b`, { mimeType: "image/png", bytes: 1 })
  unwrap(await service.registerMedia(org.editor, { key: "img/b" }))
  const { revisionId } = unwrap(await service.createPost(org.editor, { language: "en", ...fields("T", "t", doc(image("img/b", "B"))) }))
  const where = "WHERE organization_id = $1 AND id = $2"
  for (const change of ["seo = '{\"noindex\": true}'", "document_format = 'host'", `restored_from_revision_id = '${revisionId}'`]) {
    await expect(world.db.fresh(`UPDATE scriptum_revisions SET ${change} ${where}`, [org.id, revisionId])).rejects.toThrow(/immutable/)
  }
  await expect(world.db.fresh("UPDATE scriptum_revision_media SET media_key = media_key WHERE organization_id = $1", [org.id])).rejects.toThrow(/immutable/)
  await expect(world.db.fresh("DELETE FROM scriptum_revision_media WHERE organization_id = $1", [org.id])).rejects.toThrow(/immutable/)
  expect(await world.db.fresh("SELECT media_key FROM scriptum_revision_media WHERE organization_id = $1", [org.id])).toEqual([{ media_key: "img/b" }])
})

it("C04: a 0.2.1 database with data upgrades in place, refusing orphans first, and keeps serving old revisions", async () => {
  const db = await createTestDatabase()
  cleanup.push(() => db.drop())
  const only0001 = mkdtempSync(join(tmpdir(), "scriptum-0001-"))
  cleanup.push(() => rmSync(only0001, { recursive: true, force: true }))
  copyFileSync(join(migrationsDirectory, "0001_editorial_core.sql"), join(only0001, "0001_editorial_core.sql"))
  await migrate(db.pool(), only0001)

  const a = "org-a"
  const b = "org-b"
  const post = "00000000-0000-4000-8000-000000000001"
  const r0 = "00000000-0000-4000-8000-0000000000a0"
  const r1 = "00000000-0000-4000-8000-0000000000a1"
  const hostDoc = JSON.stringify({ type: "doc", blocks: [{ type: "paragraph", text: "Old" }] })
  await db.fresh(`INSERT INTO scriptum_posts (organization_id, id, created_by) VALUES ($1, $2, 'ana')`, [a, post])
  await db.fresh(`INSERT INTO scriptum_revisions (organization_id, id, post_id, language, state, author_id, title, slug, excerpt, metadata, document)
    VALUES ($1, $2, $4, 'en', 'published', 'ana', 'Queues v0', 'queues', '', '{}', $5),
           ($1, $3, $4, 'en', 'published', 'ana', 'Queues', 'queues', '', '{}', $5)`, [a, r0, r1, post, hostDoc])
  await db.fresh(`INSERT INTO scriptum_variants (organization_id, post_id, language, current_revision_id) VALUES ($1, $2, 'en', $3)`, [a, post, r1])
  await db.fresh(`INSERT INTO scriptum_publications (organization_id, post_id, language, revision_id, slug, published_at)
    VALUES ($1, $2, 'en', $3, 'queues', '2026-02-01T00:00:00.123456Z')`, [a, post, r1])
  await db.fresh(`INSERT INTO scriptum_publication_history (organization_id, post_id, language, revision_id, previous_revision_id, slug, actor_id, published_at)
    VALUES ($1, $2, 'en', $3, NULL, 'queues', 'ana', '2026-01-01T00:00:00.654321Z'),
           ($1, $2, 'en', $4, $3, 'queues', 'ana', '2026-02-01T00:00:00.123456Z')`, [a, post, r0, r1])
  for (const [org, type] of [[a, "revision.saved"], [b, "revision.saved"], [a, "publication.published"], [b, "publication.published"], [a, "publication.published"]] as const) {
    await db.fresh(`INSERT INTO scriptum_events (organization_id, type, post_id, data) VALUES ($1, $2, NULL, '{}')`, [org, type])
  }
  // A history row written by hand without a post.
  await db.fresh(`INSERT INTO scriptum_publication_history (organization_id, post_id, language, revision_id, slug, actor_id)
    VALUES ($1, '00000000-0000-4000-8000-0000000000ff', 'en', $2, 'ghost', 'ana')`, [a, r1])

  // Upgrades pass by 0.5 before 0005.
  const until0004 = mkdtempSync(join(tmpdir(), "scriptum-0004-"))
  cleanup.push(() => rmSync(until0004, { recursive: true, force: true }))
  const steps = ["0002_editorial_content.sql", "0003_taxonomy_schedules.sql", "0004_agents.sql"]
  for (const file of ["0001_editorial_core.sql", ...steps]) copyFileSync(join(migrationsDirectory, file), join(until0004, file))
  await expect(migrate(db.pool(), until0004)).rejects.toThrow(/without a post/)
  expect(await db.fresh("SELECT name FROM scriptum_migrations")).toEqual([{ name: "0001_editorial_core.sql" }])
  expect(await db.fresh("SELECT to_regclass('scriptum_media') IS NULL AS absent")).toEqual([{ absent: true }])

  await db.fresh("DELETE FROM scriptum_publication_history WHERE slug = 'ghost'")
  expect(await migrate(db.pool(), until0004)).toEqual({ applied: steps })
  expect(await migrate(db.pool())).toEqual({ applied: ["0005_community.sql", "0006_call_release.sql"] })
  expect(await db.fresh(`SELECT to_char(first_published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS first FROM scriptum_publications`))
    .toEqual([{ first: "2026-01-01T00:00:00.654321" }])
  const migrated = await db.fresh<{ id: string }>("SELECT id FROM scriptum_events")
  expect(new Set(migrated.map(row => row.id)).size).toBe(5)
  for (const row of migrated) expect(row.id).toMatch(/^[\da-f-]{36}$/)
  expect(await db.fresh("SELECT organization_id, string_agg(position::text, ',' ORDER BY sequence) AS positions FROM scriptum_events GROUP BY 1 ORDER BY 1"))
    .toEqual([{ organization_id: a, positions: "1,2,3" }, { organization_id: b, positions: "1,2" }])
  expect(await db.fresh("SELECT document_format, seo FROM scriptum_revisions WHERE id = $1", [r1])).toEqual([{ document_format: "host", seo: {} }])

  // The 0.2 host keeps its block schema and serves, compares and republishes old content.
  const policy = new HostPolicy(async () => 0)
  const editor = { organizationId: a, actor: { id: "ana", kind: "human" as const } }
  policy.grant(a, "actor:ana", ["revision.read", "revision.edit", "revision.submit", "revision.approve", "publication.publish", "publication.read"], ["en"])
  const legacy = createScriptum({ store: createPostgresStore({ pool: db.pool() }), policy, blocks: permissiveBlocks, languages: ["en"] })
  expect(unwrap(await legacy.getPublished(editor, { slug: "queues", language: "en" }))).toMatchObject({
    revisionId: r1, title: "Queues", seo: { noindex: false }, mediaKeys: [], alternates: [], document: JSON.parse(hostDoc),
  })
  const { revisionId: r2 } = unwrap(await legacy.saveDraft(editor, { postId: post, language: "en", expectedRevisionId: r1, ...fields("Queues 2", "queues", JSON.parse(hostDoc)) }))
  expect(unwrap(await legacy.compareRevisions(editor, { postId: post, language: "en", fromRevisionId: r1, toRevisionId: r2 })).fields)
    .toEqual([{ field: "title", from: "Queues", to: "Queues 2" }])
  const ref = { postId: post, language: "en", revisionId: r2 }
  unwrap(await legacy.submitForReview(editor, ref))
  unwrap(await legacy.approve(editor, ref))
  unwrap(await legacy.publish(editor, { ...ref, expectedPublishedRevisionId: r1 }))
  const events = unwrap(await legacy.listEvents({ organizationId: a, after: null, limit: 100 })).events
  expect(events.map(event => event.type)).toEqual([
    "revision.saved", "publication.published", "publication.published",
    "revision.saved", "revision.transitioned", "revision.transitioned", "publication.published",
  ])
  expect(await db.fresh("SELECT last_position FROM scriptum_event_positions WHERE organization_id = $1", [a])).toEqual([{ last_position: "7" }])
})
