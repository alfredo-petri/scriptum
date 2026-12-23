import type { JsonObject, ToolRegistryPort } from "../types.ts";
export declare const FIXED_TOOLS: readonly ["read_task_variant", "propose_revision", "propose_translation"];
export type FixedTool = (typeof FIXED_TOOLS)[number];
export declare const isFixedTool: (toolId: string) => toolId is FixedTool;
/** Host or MCP tool frozen in the agent version. */
export interface FrozenTool {
    toolId: string;
    source: "host" | "mcp";
    server?: string;
    effect: "read" | "external";
    inputSchema: JsonObject;
    description?: string;
    authoring: boolean;
    hash: string;
}
type Described = NonNullable<Awaited<ReturnType<ToolRegistryPort["describe"]>>>;
/** Everything a person approves or a model sees takes part in the hash, the MCP server included. */
export declare function descriptorHash(tool: Pick<Described, "source" | "server" | "effect" | "description">, toolId: string, inputSchema: JsonObject): string;
export type ToolCheck = "same" | "tool_changed" | "authoring" | "unavailable";
/** Asks the host again and compares with the frozen descriptor; runs outside every transaction. */
export declare function recheckTool(port: ToolRegistryPort | undefined, organizationId: string, frozen: FrozenTool): Promise<ToolCheck>;
export {};
