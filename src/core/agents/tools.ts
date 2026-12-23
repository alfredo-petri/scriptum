import type { JsonObject, ToolRegistryPort } from "../types.ts"
import { digest } from "../validation.ts"
import { validateToolInputSchema } from "./json-schema.ts"

export const FIXED_TOOLS = ["read_task_variant", "propose_revision", "propose_translation"] as const
export type FixedTool = (typeof FIXED_TOOLS)[number]
export const isFixedTool = (toolId: string): toolId is FixedTool => (FIXED_TOOLS as readonly string[]).includes(toolId)

/** Host or MCP tool frozen in the agent version. */
export interface FrozenTool {
  toolId: string
  source: "host" | "mcp"
  server?: string
  effect: "read" | "external"
  inputSchema: JsonObject
  description?: string
  authoring: boolean
  hash: string
}

type Described = NonNullable<Awaited<ReturnType<ToolRegistryPort["describe"]>>>

/** Everything a person approves or a model sees takes part in the hash, the MCP server included. */
export function descriptorHash(tool: Pick<Described, "source" | "server" | "effect" | "description">, toolId: string, inputSchema: JsonObject) {
  return digest({
    toolId, source: tool.source, server: tool.server ?? null, effect: tool.effect, inputSchema, description: tool.description ?? null,
  })
}

export type ToolCheck = "same" | "tool_changed" | "authoring" | "unavailable"

/** Asks the host again and compares with the frozen descriptor; runs outside every transaction. */
export async function recheckTool(port: ToolRegistryPort | undefined, organizationId: string, frozen: FrozenTool): Promise<ToolCheck> {
  let described: Described | null
  try {
    described = await port?.describe({ organizationId, toolId: frozen.toolId }) ?? null
  } catch {
    return "unavailable"
  }
  if (!described) return "tool_changed"
  if (described.authoring === true) return "authoring"
  if (described.authoring !== false) return "tool_changed"
  const schema = validateToolInputSchema(described.inputSchema)
  return schema.ok && descriptorHash(described, frozen.toolId, schema.value) === frozen.hash ? "same" : "tool_changed"
}
