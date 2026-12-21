// @vitest-environment happy-dom
import { Editor, Mark, Node, type JSONContent } from "@tiptap/core"
import { TableKit } from "@tiptap/extension-table"
import StarterKit from "@tiptap/starter-kit"
import { afterAll, beforeAll, expect, it } from "vitest"
import type { JsonValue, Result, Scriptum } from "../src/index.ts"
import { codeBlock, doc, image, paragraph, permissiveBlocks, referenceBlocks, table, text } from "./support/blocks.ts"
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

/** Host link mark: stores only `href`; the renderer adds target and rel (spec 003, link policy). */
const Link = Mark.create({
  name: "link",
  addAttributes: () => ({ href: { default: null } }),
  parseHTML: () => [{ tag: "a[href]" }],
  renderHTML: ({ HTMLAttributes }) => ["a", HTMLAttributes, 0],
})
/** Host media node: a registered key and alternative text, never a URL. */
const Image = Node.create({
  name: "image",
  group: "block",
  atom: true,
  addAttributes: () => ({ mediaKey: { default: null }, alt: { default: null } }),
  renderHTML: ({ HTMLAttributes }) => ["figure", HTMLAttributes],
})
const Diagram = Node.create({
  name: "diagram",
  group: "block",
  atom: true,
  addAttributes: () => ({ syntax: { default: "mermaid" }, source: { default: "" } }),
  renderHTML: () => ["pre"],
})
const Demo = Node.create({
  name: "demo",
  group: "block",
  atom: true,
  addAttributes: () => ({ demoId: { default: null }, version: { default: null }, props: { default: {} } }),
  renderHTML: () => ["div"],
})
/** Same names and shapes as the reference registry; extensions the registry does not know are left out. */
const registered = [
  StarterKit.configure({ link: false, strike: false, underline: false, dropcursor: false, gapcursor: false, undoRedo: false, trailingNode: false }),
  TableKit.configure({ table: { resizable: false } }),
  Link, Image, Diagram, Demo,
]

function roundTrip(extensions: typeof registered, content: JSONContent) {
  const editor = new Editor({ extensions, content })
  try {
    return editor.getJSON()
  } finally {
    editor.destroy()
  }
}

const code = (result: Result<unknown>) => (result.ok ? "ok" : result.error.code)

it("C07: JSON produced by a Tiptap editor with the registered extensions validates against the registry", async () => {
  const org = organization(world)
  world.policy.grant(org.id, `actor:${org.editor.actor.id}`, ["media.register"], ["*"])
  storage.set(`${org.id}|img/editor`, { mimeType: "image/png", bytes: 1 })
  unwrap(await service.registerMedia(org.editor, { key: "img/editor" }))
  const authored = doc(
    { type: "heading", attrs: { level: 2 }, content: [text("From the editor")] },
    paragraph(text("bold", [{ type: "bold" }]), text(" and "), text("a link", [{ type: "link", attrs: { href: "https://example.com" } }])),
    { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("item"))] }] },
    { type: "orderedList", attrs: { start: 1 }, content: [{ type: "listItem", content: [paragraph(text("first"))] }] },
    { type: "blockquote", content: [paragraph(text("quote"))] },
    codeBlock("ts", "await queue.send(job)"),
    table([["a", "b"], ["1", "2"]]),
    { type: "diagram", attrs: { syntax: "mermaid", source: "graph TD; A-->B" } },
    image("img/editor", "Parcels"),
    { type: "demo", attrs: { demoId: "queue-simulator", version: "1", props: { workers: 3 } } },
    { type: "horizontalRule" },
  )
  const json = roundTrip(registered, authored as JSONContent)
  const saved = await service.createPost(org.editor, { language: "en", title: "Editor", slug: "editor", excerpt: "", metadata: {}, document: json as JsonValue })
  expect(saved.ok ? "ok" : JSON.stringify(saved.error.issues)).toBe("ok")
  expect(JSON.stringify(json)).toContain("queue-simulator")
})

it("C07: JSON from extensions the registry does not know is refused", async () => {
  const org = organization(world)
  const Embed = Node.create({
    name: "embed", group: "block", atom: true,
    addAttributes: () => ({ src: { default: null } }),
    renderHTML: ({ HTMLAttributes }) => ["iframe", HTMLAttributes],
  })
  const withStrike = roundTrip([StarterKit.configure({ link: false })],
    doc(paragraph(text("gone", [{ type: "strike" }]))) as JSONContent)
  const withEmbed = roundTrip([...registered, Embed], doc({ type: "embed", attrs: { src: "https://video.example.com/x" } } as never) as JSONContent)
  // Tiptap's own link extension writes target, rel and class, which the registry refuses.
  const defaultLink = roundTrip([StarterKit], doc(paragraph(text("x", [{ type: "link", attrs: { href: "https://example.com" } }]))) as JSONContent)
  expect(JSON.stringify(defaultLink)).toContain("target")
  for (const document of [withStrike, withEmbed, defaultLink]) {
    expect(code(await service.createPost(org.editor, { language: "en", title: "X", slug: "x", excerpt: "", metadata: {}, document: document as JsonValue })))
      .toBe("invalid_input")
  }
})
