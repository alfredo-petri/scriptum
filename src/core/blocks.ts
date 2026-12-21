import type { BlockSchema, Issue, Limits } from "./types.ts"

/** What Scriptum checks itself for a node, beyond the host's attribute schema. */
export type BlockCapability = "media" | "code" | "diagram" | "demo" | "table"

export interface NodeDefinition {
  /** Allowed child node types; `"text"` allows text nodes. Omit for leaf nodes. */
  readonly content?: readonly string[]
  /** Marks allowed on direct text children. */
  readonly marks?: readonly string[]
  /** Host schema for `attrs`; without it, and without a capability, the node takes no attributes. */
  readonly attrs?: BlockSchema
  readonly capability?: BlockCapability
  /** Allowed `language` of code blocks or `syntax` of diagrams. */
  readonly languages?: readonly string[]
  /** Accepted MIME types of media nodes; a trailing `/*` matches a family. */
  readonly mimeTypes?: readonly string[]
  readonly maxChildren?: number
}

export interface MarkDefinition {
  readonly attrs?: BlockSchema
  /** `link` takes only `href` (https, mailto, anchors and site paths). A mark named `link` must declare it. */
  readonly capability?: "link"
}

export interface DemoDefinition {
  /** Approved versions; any other version is refused. */
  readonly versions: readonly string[]
  readonly props: BlockSchema
}

/**
 * Block registry for Tiptap/ProseMirror JSON documents (`{ type: "doc", content: [...] }`).
 * Only registered nodes, marks and demos are stored; Scriptum never executes document content.
 */
export interface BlocksDefinition {
  readonly nodes: Readonly<Record<string, NodeDefinition>>
  readonly marks?: Readonly<Record<string, MarkDefinition>>
  readonly demos?: Readonly<Record<string, DemoDefinition>>
  /** Root node type, `doc` by default. */
  readonly root?: string
}

/** Typed identity helper: keeps literal types and lets editors check the definition. */
export function defineBlocks<const T extends BlocksDefinition>(definition: T): T {
  return definition
}

export const DOCUMENT_FORMAT = "tiptap@1"

const MEDIA_ATTRS = new Set(["mediaKey", "alt", "decorative", "caption"])
export const mediaKeyPattern = /^[A-Za-z0-9/_.-]{1,512}$/

/** Throws on a definition that cannot be enforced, so misconfiguration fails at start-up. */
export function checkDefinition(definition: BlocksDefinition) {
  const root = definition.root ?? "doc"
  const nodes = definition.nodes
  if (!nodes[root]) throw new Error(`Block registry: root node "${root}" is not registered`)
  for (const [name, node] of Object.entries(nodes)) {
    if (name === "text") throw new Error(`Block registry: "text" is built in and cannot be redefined`)
    for (const child of node.content ?? []) {
      if (child !== "text" && !nodes[child]) throw new Error(`Block registry: "${name}" allows unknown child "${child}"`)
    }
    for (const mark of node.marks ?? []) {
      if (!definition.marks?.[mark]) throw new Error(`Block registry: "${name}" allows unknown mark "${mark}"`)
    }
    if (node.capability && node.attrs) throw new Error(`Block registry: "${name}" has a capability; Scriptum validates its attributes`)
    if ((node.capability === "code" || node.capability === "diagram") && !node.languages?.length) {
      throw new Error(`Block registry: "${name}" needs a non-empty languages list`)
    }
    if (node.capability === "media" && !node.mimeTypes?.length) throw new Error(`Block registry: "${name}" needs mimeTypes`)
    if (node.capability === "demo" && !Object.keys(definition.demos ?? {}).length) {
      throw new Error(`Block registry: "${name}" is a demo node but no demo is approved`)
    }
  }
  for (const [name, mark] of Object.entries(definition.marks ?? {})) {
    // A link without the capability would store unchecked hrefs.
    if (name === "link" && mark.capability !== "link") throw new Error(`Block registry: mark "link" needs capability "link"`)
  }
}

export interface DocumentCheck {
  issues: Issue[]
  /** Media key → accepted MIME types of each node that uses it. */
  media: Map<string, (readonly string[])[]>
}

type Raw = Record<string, unknown>
const isObject = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value)
const bytes = (value: string) => Buffer.byteLength(value, "utf8")

export function isSafeHref(href: string) {
  if (/[\s\\]/.test(href) || /[\u0000-\u001f]/.test(href)) return false
  if (href.startsWith("#")) return true
  if (href.startsWith("/")) return !href.startsWith("//")
  return /^https:\/\/[^/]/i.test(href) || /^mailto:[^/]/i.test(href)
}

/**
 * Runs a host schema. Scriptum stores the input, so the schema must accept it as is: keys it drops
 * (a non-strict object stripping `onclick`) or values it transforms are refused (invariant 3).
 */
async function standard(schema: BlockSchema, value: unknown, path: string, issues: Issue[]) {
  const result = await schema["~standard"].validate(value)
  if (result.issues) {
    for (const issue of result.issues) {
      const segments = (issue.path ?? []).map(segment => (typeof segment === "object" ? String(segment.key) : String(segment)))
      issues.push({ path: [path, ...segments].join("."), message: issue.message })
    }
    return
  }
  unchanged(value, result.value, path, issues)
}

function unchanged(input: unknown, output: unknown, path: string, issues: Issue[]) {
  if (Array.isArray(input)) {
    if (!Array.isArray(output) || output.length !== input.length) return void issues.push({ path, message: "The registry schema would change this value" })
    input.forEach((item, index) => unchanged(item, output[index], `${path}.${index}`, issues))
  } else if (isObject(input)) {
    if (!isObject(output)) return void issues.push({ path, message: "The registry schema would change this value" })
    for (const key of Object.keys(input)) {
      if (!Object.hasOwn(output, key)) issues.push({ path: `${path}.${key}`, message: "Attribute is not declared by the registry" })
      else unchanged(input[key], output[key], `${path}.${key}`, issues)
    }
  } else if (!Object.is(input, output)) {
    issues.push({ path, message: "The registry schema would change this value; send it normalized" })
  }
}

/** Validates a document against the registry; collects media keys for the caller to resolve in the organization. */
export async function checkDocument(definition: BlocksDefinition, document: unknown, limits: Limits): Promise<DocumentCheck> {
  const issues: Issue[] = []
  const media = new Map<string, (readonly string[])[]>()
  const root = definition.root ?? "doc"
  let count = 0
  const fail = (path: string, message: string) => { issues.push({ path, message }) }

  async function visit(node: unknown, path: string, depth: number, allowed: readonly string[], marks: readonly string[]) {
    if (issues.length > 50) return
    count += 1
    if (count > limits.documentNodes) return fail("document", `More than ${limits.documentNodes} nodes`)
    if (depth > limits.documentDepth) return fail(path, `Nested deeper than ${limits.documentDepth} levels`)
    if (!isObject(node) || typeof node.type !== "string") return fail(path, "Expected a node with a type")
    if (!allowed.includes(node.type)) return fail(`${path}.type`, `Node "${node.type}" is not allowed here`)

    if (node.type === "text") {
      for (const key of Object.keys(node)) if (!["type", "text", "marks"].includes(key)) fail(`${path}.${key}`, "Unknown property")
      if (typeof node.text !== "string" || node.text.length === 0) fail(`${path}.text`, "Text must be a non-empty string")
      if (node.marks !== undefined) {
        if (!Array.isArray(node.marks)) return fail(`${path}.marks`, "Expected an array")
        for (const [index, mark] of node.marks.entries()) await visitMark(mark, `${path}.marks.${index}`, marks)
      }
      return
    }

    const spec = definition.nodes[node.type]
    if (!spec) return fail(`${path}.type`, `Node "${node.type}" is not registered`)
    for (const key of Object.keys(node)) if (!["type", "attrs", "content"].includes(key)) fail(`${path}.${key}`, "Unknown property")
    await visitAttrs(spec, node.attrs, `${path}.attrs`)

    const children = node.content
    // Code blocks hold plain text only, whatever the definition says.
    const allowedChildren = spec.capability === "code" ? ["text"] : spec.content
    if (children === undefined) return
    if (!allowedChildren) return fail(`${path}.content`, `Node "${node.type}" takes no content`)
    if (!Array.isArray(children)) return fail(`${path}.content`, "Expected an array")
    if (spec.maxChildren !== undefined && children.length > spec.maxChildren) {
      fail(`${path}.content`, `More than ${spec.maxChildren} children`)
    }
    if (spec.capability === "table") {
      if (children.length > limits.tableRows) fail(`${path}.content`, `More than ${limits.tableRows} rows`)
      for (const [index, row] of children.entries()) {
        if (isObject(row) && Array.isArray(row.content) && row.content.length > limits.tableColumns) {
          fail(`${path}.content.${index}.content`, `More than ${limits.tableColumns} columns`)
        }
      }
    }
    if (spec.capability === "code") {
      const source = children.map(child => (isObject(child) && typeof child.text === "string" ? child.text : "")).join("")
      if (bytes(source) > limits.codeBytes) fail(`${path}.content`, `Code is larger than ${limits.codeBytes} bytes`)
    }
    for (const [index, child] of children.entries()) {
      await visit(child, `${path}.content.${index}`, depth + 1, allowedChildren, spec.capability === "code" ? [] : spec.marks ?? [])
    }
  }

  async function visitAttrs(spec: NodeDefinition, attrs: unknown, path: string) {
    if (attrs !== undefined && !isObject(attrs)) return fail(path, "Expected an object")
    const values = attrs ?? {}
    switch (spec.capability) {
      case "media": {
        for (const key of Object.keys(values)) if (!MEDIA_ATTRS.has(key)) fail(`${path}.${key}`, "Media nodes reference a registered key, not URLs or other attributes")
        const key = values.mediaKey
        if (typeof key !== "string" || !mediaKeyPattern.test(key)) return fail(`${path}.mediaKey`, "Expected a media key")
        const decorative = values.decorative === true
        if (values.decorative !== undefined && typeof values.decorative !== "boolean") fail(`${path}.decorative`, "Expected a boolean")
        const alt = values.alt
        if (alt !== undefined && (typeof alt !== "string" || alt.length > limits.alt)) fail(`${path}.alt`, `Expected text up to ${limits.alt} characters`)
        if (!decorative && (typeof alt !== "string" || alt.trim() === "")) fail(`${path}.alt`, "Alternative text is required unless the media is decorative")
        if (values.caption !== undefined && typeof values.caption !== "string") fail(`${path}.caption`, "Expected text")
        media.set(key, [...(media.get(key) ?? []), spec.mimeTypes!])
        return
      }
      case "code": {
        for (const key of Object.keys(values)) if (key !== "language") fail(`${path}.${key}`, "Unknown attribute")
        if (!spec.languages!.includes(values.language as string)) fail(`${path}.language`, "Language is not registered")
        return
      }
      case "diagram": {
        for (const key of Object.keys(values)) if (key !== "syntax" && key !== "source") fail(`${path}.${key}`, "Unknown attribute")
        if (!spec.languages!.includes(values.syntax as string)) fail(`${path}.syntax`, "Diagram syntax is not registered")
        if (typeof values.source !== "string") fail(`${path}.source`, "Expected text")
        else if (bytes(values.source) > limits.codeBytes) fail(`${path}.source`, `Diagram is larger than ${limits.codeBytes} bytes`)
        return
      }
      case "demo": {
        for (const key of Object.keys(values)) if (!["demoId", "version", "props"].includes(key)) fail(`${path}.${key}`, "Unknown attribute")
        const demo = typeof values.demoId === "string" && Object.hasOwn(definition.demos ?? {}, values.demoId)
          ? definition.demos![values.demoId]!
          : undefined
        if (!demo) return fail(`${path}.demoId`, "Demo is not approved")
        if (!demo.versions.includes(values.version as string)) return fail(`${path}.version`, "Demo version is not approved")
        await standard(demo.props, values.props ?? {}, `${path}.props`, issues)
        return
      }
      default:
        if ("src" in values) fail(`${path}.src`, "Reference media by key through a media node, not by URL")
        if ("href" in values && (typeof values.href !== "string" || !isSafeHref(values.href))) {
          fail(`${path}.href`, "Use https, mailto, #anchors or site paths")
        }
        if (spec.attrs) await standard(spec.attrs, attrs, path, issues)
        else if (attrs !== undefined && Object.keys(values).length > 0) fail(path, "This node takes no attributes")
    }
  }

  async function visitMark(mark: unknown, path: string, allowed: readonly string[]) {
    if (!isObject(mark) || typeof mark.type !== "string") return fail(path, "Expected a mark with a type")
    const spec = allowed.includes(mark.type) ? definition.marks?.[mark.type] : undefined
    if (!spec) return fail(`${path}.type`, `Mark "${mark.type}" is not allowed here`)
    for (const key of Object.keys(mark)) if (key !== "type" && key !== "attrs") fail(`${path}.${key}`, "Unknown property")
    if (mark.attrs !== undefined && !isObject(mark.attrs)) return fail(`${path}.attrs`, "Expected an object")
    const attrs = mark.attrs ?? {}
    if (spec.capability === "link") {
      for (const key of Object.keys(attrs)) if (key !== "href") fail(`${path}.attrs.${key}`, "Unknown attribute")
      if (typeof attrs.href !== "string" || !isSafeHref(attrs.href)) fail(`${path}.attrs.href`, "Use https, mailto, #anchors or site paths")
    } else if (spec.attrs) {
      // Any href, whatever the mark, follows the link rules.
      if ("href" in attrs && (typeof attrs.href !== "string" || !isSafeHref(attrs.href))) fail(`${path}.attrs.href`, "Use https, mailto, #anchors or site paths")
      await standard(spec.attrs, mark.attrs, `${path}.attrs`, issues)
    } else if (Object.keys(attrs).length > 0) {
      fail(`${path}.attrs`, "This mark takes no attributes")
    }
  }

  await visit(document, "document", 1, [root], [])
  return { issues, media }
}

export type RenderNode = { type: string; attrs?: Record<string, unknown>; content?: RenderNode[]; text?: string; marks?: RenderMark[] }
export type RenderMark = { type: string; attrs?: Record<string, unknown> }

export interface Renderers<T> {
  nodes: Record<string, (node: RenderNode, children: T[]) => T>
  text: (text: string, marks: RenderMark[]) => T
}

/**
 * Builds a renderer that walks a validated document. Every registered node needs a renderer, checked here,
 * so a registry change cannot silently drop content. Output type and escaping are the host's responsibility.
 */
export function createRenderer<T>(definition: BlocksDefinition, renderers: Renderers<T>) {
  const missing = Object.keys(definition.nodes).filter(name => !renderers.nodes[name])
  if (missing.length > 0) throw new Error(`Missing renderers for ${missing.join(", ")}`)
  const render = (node: RenderNode): T => {
    if (node.type === "text") return renderers.text(node.text ?? "", node.marks ?? [])
    const renderer = renderers.nodes[node.type]
    if (!renderer || !Object.hasOwn(definition.nodes, node.type)) throw new Error(`Node "${node.type}" is not registered`)
    return renderer(node, (node.content ?? []).map(render))
  }
  return render
}
