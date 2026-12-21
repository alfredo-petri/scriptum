import { z } from "zod"

/** Accepts any document, like a 0.2 host that left validation to the registry. */
export const permissiveBlocks = {
  "~standard": { version: 1 as const, vendor: "test", validate: (value: unknown) => ({ value }) },
}

const inline = ["text", "hardBreak"] as const
const textMarks = ["bold", "italic", "code", "link"] as const
const blockNodes = ["paragraph", "heading", "bulletList", "orderedList", "blockquote", "horizontalRule",
  "codeBlock", "table", "diagram", "image", "demo"] as const

/** Reference registry from the manual: Tiptap StarterKit-like nodes plus tables, diagrams, media and demos. */
export const referenceBlocks = {
  nodes: {
    doc: { content: blockNodes },
    paragraph: { content: inline, marks: textMarks },
    heading: { content: inline, marks: textMarks, attrs: z.object({ level: z.number().int().min(1).max(6) }).strict() },
    bulletList: { content: ["listItem"] },
    orderedList: { content: ["listItem"], attrs: z.object({ start: z.number().int().min(1) }).strict().optional() },
    listItem: { content: ["paragraph", "bulletList", "orderedList"] },
    blockquote: { content: ["paragraph"] },
    hardBreak: {},
    horizontalRule: {},
    codeBlock: { capability: "code", languages: ["ts", "js", "sql", "sh", "text"] },
    table: { content: ["tableRow"], maxChildren: 200 },
    tableRow: { content: ["tableHeader", "tableCell"], maxChildren: 20 },
    tableHeader: { content: ["paragraph"] },
    tableCell: { content: ["paragraph"] },
    diagram: { capability: "diagram", languages: ["mermaid"] },
    image: { capability: "media", mimeTypes: ["image/png", "image/jpeg", "image/webp", "image/avif"] },
    demo: { capability: "demo" },
  },
  marks: {
    bold: {},
    italic: {},
    code: {},
    link: { capability: "link" },
  },
  demos: {
    "queue-simulator": { versions: ["1"], props: z.object({ workers: z.number().int().min(1).max(8) }).strict() },
  },
} as const

type Node = { type: string; attrs?: Record<string, unknown>; content?: Node[]; text?: string; marks?: { type: string; attrs?: Record<string, unknown> }[] }

export const text = (value: string, marks?: Node["marks"]): Node => ({ type: "text", text: value, ...(marks ? { marks } : {}) })
export const paragraph = (...content: Node[]): Node => ({ type: "paragraph", content })
export const doc = (...content: Node[]) => ({ type: "doc", content })
export const image = (mediaKey: string, alt: string): Node => ({ type: "image", attrs: { mediaKey, alt } })
export const codeBlock = (language: string, code: string): Node => ({ type: "codeBlock", attrs: { language }, content: [text(code)] })
export const table = (rows: string[][]): Node => ({
  type: "table",
  content: rows.map((row, index) => ({
    type: "tableRow",
    content: row.map(cell => ({ type: index === 0 ? "tableHeader" : "tableCell", content: [paragraph(text(cell))] })),
  })),
})
