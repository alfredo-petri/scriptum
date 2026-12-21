import type { AgentReference, Context, JsonObject, Scriptum } from "../../src/index.ts"

/**
 * Two application entries (D01): an editor form and an MCP-style tool call.
 * Each maps its own input shape onto the same service; neither adds rules.
 */
export interface TranslationForm {
  post: string
  from: { language: string; revision: string }
  to: { language: string; base: string | null }
  agent: AgentReference
  options?: JsonObject
}

export function uiEntry(service: Scriptum, ctx: Context) {
  return {
    requestTranslation(form: TranslationForm) {
      return service.requestTranslation(ctx, {
        postId: form.post,
        sourceLanguage: form.from.language,
        sourceRevisionId: form.from.revision,
        targetLanguage: form.to.language,
        targetBaseRevisionId: form.to.base,
        agent: form.agent,
        ...(form.options ? { options: form.options } : {}),
      })
    },
  }
}

export interface ToolCall {
  name: string
  arguments: Record<string, unknown>
}

export function mcpEntry(service: Scriptum, ctx: Context) {
  return {
    async call(tool: ToolCall) {
      const args = tool.arguments
      if (tool.name !== "request_translation") throw new Error(`Unknown tool ${tool.name}`)
      return service.requestTranslation(ctx, {
        postId: String(args.post_id),
        sourceLanguage: String(args.source_language),
        sourceRevisionId: String(args.source_revision_id),
        targetLanguage: String(args.target_language),
        targetBaseRevisionId: args.target_base_revision_id === null ? null : String(args.target_base_revision_id),
        agent: args.agent as AgentReference,
        ...(args.options ? { options: args.options as JsonObject } : {}),
      })
    },
  }
}
