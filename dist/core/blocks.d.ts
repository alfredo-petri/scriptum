import type { BlockSchema, Issue, Limits } from "./types.ts";
/** What Scriptum checks itself for a node, beyond the host's attribute schema. */
export type BlockCapability = "media" | "code" | "diagram" | "demo" | "table";
export interface NodeDefinition {
    /** Allowed child node types; `"text"` allows text nodes. Omit for leaf nodes. */
    readonly content?: readonly string[];
    /** Marks allowed on direct text children. */
    readonly marks?: readonly string[];
    /** Host schema for `attrs`; without it, and without a capability, the node takes no attributes. */
    readonly attrs?: BlockSchema;
    readonly capability?: BlockCapability;
    /** Allowed `language` of code blocks or `syntax` of diagrams. */
    readonly languages?: readonly string[];
    /** Accepted MIME types of media nodes; a trailing `/*` matches a family. */
    readonly mimeTypes?: readonly string[];
    readonly maxChildren?: number;
}
export interface MarkDefinition {
    readonly attrs?: BlockSchema;
    /** `link` takes only `href` (https, mailto, anchors and site paths). A mark named `link` must declare it. */
    readonly capability?: "link";
}
export interface DemoDefinition {
    /** Approved versions; any other version is refused. */
    readonly versions: readonly string[];
    readonly props: BlockSchema;
}
/**
 * Block registry for Tiptap/ProseMirror JSON documents (`{ type: "doc", content: [...] }`).
 * Only registered nodes, marks and demos are stored; Scriptum never executes document content.
 */
export interface BlocksDefinition {
    readonly nodes: Readonly<Record<string, NodeDefinition>>;
    readonly marks?: Readonly<Record<string, MarkDefinition>>;
    readonly demos?: Readonly<Record<string, DemoDefinition>>;
    /** Root node type, `doc` by default. */
    readonly root?: string;
}
/** Typed identity helper: keeps literal types and lets editors check the definition. */
export declare function defineBlocks<const T extends BlocksDefinition>(definition: T): T;
export declare const DOCUMENT_FORMAT = "tiptap@1";
export declare const mediaKeyPattern: RegExp;
/** Throws on a definition that cannot be enforced, so misconfiguration fails at start-up. */
export declare function checkDefinition(definition: BlocksDefinition): void;
export interface DocumentCheck {
    issues: Issue[];
    /** Media key → accepted MIME types of each node that uses it. */
    media: Map<string, (readonly string[])[]>;
}
export declare function isSafeHref(href: string): boolean;
/** Validates a document against the registry; collects media keys for the caller to resolve in the organization. */
export declare function checkDocument(definition: BlocksDefinition, document: unknown, limits: Limits): Promise<DocumentCheck>;
export type RenderNode = {
    type: string;
    attrs?: Record<string, unknown>;
    content?: RenderNode[];
    text?: string;
    marks?: RenderMark[];
};
export type RenderMark = {
    type: string;
    attrs?: Record<string, unknown>;
};
export interface Renderers<T> {
    nodes: Record<string, (node: RenderNode, children: T[]) => T>;
    text: (text: string, marks: RenderMark[]) => T;
}
/**
 * Builds a renderer that walks a validated document. Every registered node needs a renderer, checked here,
 * so a registry change cannot silently drop content. Output type and escaping are the host's responsibility.
 */
export declare function createRenderer<T>(definition: BlocksDefinition, renderers: Renderers<T>): (node: RenderNode) => T;
