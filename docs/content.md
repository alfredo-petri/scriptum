# Content: documents, blocks, media and SEO

How Scriptum stores the body of a revision in v0.4.0: Tiptap JSON validated by blocks you register, media referenced by key, and search metadata per language. Commands are in the [reference](reference.md#commands).

## Document format

A document is Tiptap/ProseMirror JSON: `{ "type": "doc", "content": [ ... ] }`. Nodes have `type`, optional `attrs` and `content`; text nodes have `text` and optional `marks`. Revisions saved with a registry are stored as format `tiptap@1`; revisions written by 0.2 keep the `host` format and are never rewritten.

Scriptum validates the structure itself and has no runtime dependency on Tiptap. It never renders, loads or executes document content: a node or mark that is not registered — `script`, raw `html`, an iframe embed, an unapproved demo — is refused with `invalid_input` and no effect.

## Block registry

Pass `content: defineBlocks({ nodes, marks, demos })` to `createScriptum`:

- **`nodes`**: for each node type, `content` (allowed child types; `"text"` allows text nodes), `marks` (allowed on its text), `attrs` (a Standard Schema validator such as Zod 4; without it the node takes no attributes) and `maxChildren`.
- **Capabilities**, where Scriptum validates the attributes itself:
  - `media`: `mediaKey`, `alt` (required unless `decorative: true`) and `caption?`, with `mimeTypes` accepted by the node. No URLs.
  - `code`: `language` from your `languages` list; plain text content, up to `codeBytes`.
  - `diagram`: `syntax` from your `languages` list and a `source` string, up to `codeBytes`. Scriptum stores the source; your renderer decides how to draw it.
  - `demo`: `demoId` and `version` from the approved `demos`, and `props` validated by that demo's schema.
  - `table`: at most `tableRows` rows of `tableColumns` cells (200 × 20 by default).
- **`marks`**: `attrs` schema, or `capability: "link"`. A mark named `link` must declare it.
- **Schemas see the stored value.** Scriptum stores the attributes you send, so each `attrs` and demo `props` schema must accept them unchanged: a key the schema would drop (for example `onclick` stripped by a non-strict Zod object) or a value it would transform (such as `.trim()`) is refused with `invalid_input`. Prefer strict schemas (`z.object({...}).strict()`) and send normalized values; defaults the schema would add are ignored.
- **`demos`**: approved interactive components, `{ versions, props }`. The list lives in your code and is reviewed like code.

Links accept only `href`, and only `https://…`, `mailto:…`, `#anchors` or site paths starting with a single `/`. `javascript:`, `data:`, other schemes, backslashes and protocol-relative `//host` are refused. Any other mark or node attribute named `href` follows the same rule, and any `src` attribute is refused: reference media by key.

### Reference registry

A registry that matches Tiptap's StarterKit and TableKit output, plus media, diagrams and demos. Adapt it to the extensions your editor loads.

```ts
import { z } from "zod"
import { defineBlocks } from "@alfredo-petri/scriptum"

const inline = ["text", "hardBreak"]
const textMarks = ["bold", "italic", "code", "link"]
const cell = z.object({
  colspan: z.number().int().min(1).max(20),
  rowspan: z.number().int().min(1).max(200),
  colwidth: z.array(z.number().int().positive()).max(20).nullable(),
  align: z.enum(["left", "center", "right"]).nullable().optional(),
}).strict().optional()

export const content = defineBlocks({
  nodes: {
    doc: { content: ["paragraph", "heading", "bulletList", "orderedList", "blockquote", "horizontalRule", "codeBlock", "table", "diagram", "image", "demo"] },
    paragraph: { content: inline, marks: textMarks },
    heading: { content: inline, marks: textMarks, attrs: z.object({ level: z.number().int().min(1).max(6) }).strict() },
    bulletList: { content: ["listItem"] },
    orderedList: { content: ["listItem"], attrs: z.object({ start: z.number().int().min(1), type: z.string().max(16).nullable().optional() }).strict().optional() },
    listItem: { content: ["paragraph", "bulletList", "orderedList"] },
    blockquote: { content: ["paragraph"] },
    hardBreak: {},
    horizontalRule: {},
    codeBlock: { capability: "code", languages: ["ts", "js", "sql", "sh", "text"] },
    table: { capability: "table", content: ["tableRow"] },
    tableRow: { content: ["tableHeader", "tableCell"] },
    tableHeader: { content: ["paragraph"], attrs: cell },
    tableCell: { content: ["paragraph"], attrs: cell },
    diagram: { capability: "diagram", languages: ["mermaid"] },
    image: { capability: "media", mimeTypes: ["image/png", "image/jpeg", "image/webp", "image/avif"] },
    demo: { capability: "demo" },
  },
  marks: { bold: {}, italic: {}, code: {}, link: { capability: "link" } },
  demos: {
    "queue-simulator": { versions: ["1"], props: z.object({ workers: z.number().int().min(1).max(8) }).strict() },
  },
})
```

### Tiptap editor setup

Configure the editor so it produces only what you registered. With Tiptap 3:

- `StarterKit.configure({ link: false, strike: false, underline: false })` and register your own `link` mark whose only attribute is `href`. Tiptap's default link extension writes `target`, `rel` and `class`, which the registry refuses; add `target` and `rel` in your renderer instead.
- `TableKit` writes `colspan`, `rowspan`, `colwidth` and `align` on cells, accepted by the `cell` schema above.
- Media, diagram and demo nodes are custom nodes with the attributes above. Your upload flow stores the file in your storage, then calls `registerMedia` with its key.

Scriptum's own test suite runs a Tiptap 3 editor with this configuration and validates its `getJSON()` output against the reference registry.

## Rendering

`createRenderer(content, { nodes, text })` returns a function that walks a validated document and calls your renderer per node, with the rendered children. It throws at creation if a registered node has no renderer, so a registry change cannot silently drop content. Output type and escaping are yours: escape text and attributes for HTML, and resolve media keys to URLs here.

```ts
import { createRenderer } from "@alfredo-petri/scriptum"

const render = createRenderer<string>(content, {
  text: (text, marks) => marks.reduce((html, mark) =>
    mark.type === "link" ? `<a href="${escape(String(mark.attrs?.href))}" rel="noopener">${html}</a>` : `<${tag(mark.type)}>${html}</${tag(mark.type)}>`, escape(text)),
  nodes: {
    doc: (_, children) => children.join(""),
    paragraph: (_, children) => `<p>${children.join("")}</p>`,
    image: node => `<img src="${escape(cdn.url(String(node.attrs?.mediaKey)))}" alt="${escape(String(node.attrs?.alt ?? ""))}">`,
    // …one entry per registered node
  },
})
```

## Media

Scriptum never uploads files or stores URLs. Your host owns storage and implements one port:

```ts
const media: MediaStoragePort = {
  stat: async ({ organizationId, key }) => {
    const head = await storage.head(organizationId, key) // your storage, any provider
    return head ? { mimeType: head.contentType, bytes: head.size, width: head.width, height: head.height } : null
  },
}
```

1. Upload the file to your storage under a key of `A-Z a-z 0-9 / _ . -` (up to 512 characters). **Keys appear in events and media usage: derive them from a UUID, never from the uploaded file name or other personal data.**
2. Call `registerMedia(context, { key })` (`media.register` with language `*`). Scriptum asks `stat` only after the policy allows, stores type, size and dimensions, and emits `media.registered`. Repeating it returns the existing record with `created: false`. A missing key is `invalid_input`; an unreachable storage is `unavailable`.
3. Reference the key in media nodes or in `seo.imageMediaKey`. On save, every key must be registered in the organization with a MIME type the node accepts; the links between revision and media are immutable.
4. `getMediaUsage(context, { key })` lists the revisions and current publications that use a key, in the languages you may read — check it before deleting a file from your storage.

Readers receive `mediaKeys` with each publication and resolve URLs in your renderer, so you can switch providers or sign URLs without touching content.

## SEO

Each revision has an optional `seo` object, translated and reviewed with the content:

| Field | Rule |
| --- | --- |
| `title`, `description` | Up to 300 and 1,000 characters. |
| `canonicalPath` | Site path starting with a single `/`, without control characters; never an absolute or protocol-relative URL. |
| `noindex` | Boolean, `false` by default. |
| `imageMediaKey` | Registered key for social previews; `seoImageTypes` defaults to `["image/*"]`. MIME matches ignore case; new registrations use lowercase. |

`getPublished` returns `seo` and `alternates` — the other languages of the same post that have a publication you may read, with their slugs — to build `hreflang` links. There is never a fallback to drafts or to another language.
