import { digest } from "../validation.js";
import { validateToolInputSchema } from "./json-schema.js";
export const FIXED_TOOLS = ["read_task_variant", "propose_revision", "propose_translation"];
export const isFixedTool = (toolId) => FIXED_TOOLS.includes(toolId);
/** Everything a person approves or a model sees takes part in the hash, the MCP server included. */
export function descriptorHash(tool, toolId, inputSchema) {
    return digest({
        toolId, source: tool.source, server: tool.server ?? null, effect: tool.effect, inputSchema, description: tool.description ?? null,
    });
}
/** Asks the host again and compares with the frozen descriptor; runs outside every transaction. */
export async function recheckTool(port, organizationId, frozen) {
    let described;
    try {
        described = await port?.describe({ organizationId, toolId: frozen.toolId }) ?? null;
    }
    catch {
        return "unavailable";
    }
    if (!described)
        return "tool_changed";
    if (described.authoring === true)
        return "authoring";
    if (described.authoring !== false)
        return "tool_changed";
    const schema = validateToolInputSchema(described.inputSchema);
    return schema.ok && descriptorHash(described, frozen.toolId, schema.value) === frozen.hash ? "same" : "tool_changed";
}
