import type { AgentReference, Content, Context, JsonObject, Result, Scriptum, TranslationUsage } from "../../src/index.ts"

/**
 * Two application entries (D01): an editor form adapter and an MCP-style tool adapter.
 * Each maps its own input shape onto the same service and adds no rules of its own.
 */
export interface TranslationForm {
  post: string
  from: { language: string; revision: string }
  to: { language: string; base: string | null }
  agent: AgentReference
  options?: JsonObject
}

/** Channel-neutral vocabulary used by the parity matrix. */
export interface Entry {
  createPost(language: string, content: Content): Promise<Result<{ postId: string; revisionId: string }>>
  saveDraft(post: string, language: string, base: string | null, content: Content): Promise<Result<{ revisionId: string }>>
  submit(post: string, language: string, revision: string): Promise<Result<unknown>>
  approve(post: string, language: string, revision: string): Promise<Result<unknown>>
  publish(post: string, language: string, revision: string, previous: string | null): Promise<Result<unknown>>
  requestTranslation(form: TranslationForm): Promise<Result<{ operationId: string }>>
  regenerate(operation: string, intent: string, source: string, base: string | null): Promise<Result<{ operationId: string }>>
  job(operation: string): Promise<Result<unknown>>
  complete(operation: string, result: Content, usage: TranslationUsage): Promise<Result<{ proposalId: string }>>
  accept(proposal: string): Promise<Result<{ revisionId: string }>>
  reject(proposal: string): Promise<Result<unknown>>
  proposal(proposal: string): Promise<Result<unknown>>
  variant(post: string, language: string): Promise<Result<unknown>>
  published(language: string, slug: string): Promise<Result<unknown>>
  publishedById(post: string, language: string): Promise<Result<unknown>>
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

/** Editor form adapter: the screen holds post, language and the revision it displays. */
export function uiEntryFor(service: Scriptum, ctx: Context): Entry {
  return {
    createPost: (language, content) => service.createPost(ctx, { language, ...content }),
    saveDraft: (postId, language, expectedRevisionId, content) =>
      service.saveDraft(ctx, { postId, language, expectedRevisionId, ...content }),
    submit: (postId, language, revisionId) => service.submitForReview(ctx, { postId, language, revisionId }),
    approve: (postId, language, revisionId) => service.approve(ctx, { postId, language, revisionId }),
    publish: (postId, language, revisionId, expectedPublishedRevisionId) =>
      service.publish(ctx, { postId, language, revisionId, expectedPublishedRevisionId }),
    requestTranslation: form => uiEntry(service, ctx).requestTranslation(form),
    regenerate: (previousOperationId, intentId, sourceRevisionId, targetBaseRevisionId) =>
      service.regenerateTranslation(ctx, { previousOperationId, intentId, sourceRevisionId, targetBaseRevisionId }),
    job: operationId => service.getTranslationJob(ctx, { operationId }),
    complete: (operationId, result, usage) => service.completeTranslation(ctx, { operationId, result, usage }),
    accept: proposalId => service.acceptProposal(ctx, { proposalId }),
    reject: proposalId => service.rejectProposal(ctx, { proposalId }),
    proposal: proposalId => service.getProposal(ctx, { proposalId }),
    variant: (postId, language) => service.getVariant(ctx, { postId, language }),
    published: (language, slug) => service.getPublished(ctx, { language, slug }),
    publishedById: (postId, language) => service.getPublished(ctx, { postId, language }),
  }
}

export interface ToolCall {
  name: string
  arguments: Record<string, unknown>
}

type Args = Record<string, unknown>
const text = (value: unknown) => (value === null || value === undefined ? value : String(value)) as string
const nullable = (value: unknown) => (value === null ? null : String(value))
const contentOf = (args: Args) => ({
  title: text(args.title), slug: text(args.slug), excerpt: text(args.excerpt),
  metadata: args.metadata as JsonObject, document: args.document as Content["document"],
})

/** MCP-style tool adapter: snake_case arguments, one tool per command. */
export function mcpEntry(service: Scriptum, ctx: Context) {
  const tools: Record<string, (args: Args) => Promise<Result<unknown>>> = {
    create_post: args => service.createPost(ctx, { language: text(args.language), ...contentOf(args) }),
    save_draft: args => service.saveDraft(ctx, {
      postId: text(args.post_id), language: text(args.language), expectedRevisionId: nullable(args.expected_revision_id), ...contentOf(args),
    }),
    submit_for_review: args => service.submitForReview(ctx, {
      postId: text(args.post_id), language: text(args.language), revisionId: text(args.revision_id),
    }),
    approve_revision: args => service.approve(ctx, {
      postId: text(args.post_id), language: text(args.language), revisionId: text(args.revision_id),
    }),
    publish_revision: args => service.publish(ctx, {
      postId: text(args.post_id), language: text(args.language), revisionId: text(args.revision_id),
      expectedPublishedRevisionId: nullable(args.expected_published_revision_id),
    }),
    request_translation: args => service.requestTranslation(ctx, {
      postId: text(args.post_id),
      sourceLanguage: text(args.source_language),
      sourceRevisionId: text(args.source_revision_id),
      targetLanguage: text(args.target_language),
      targetBaseRevisionId: nullable(args.target_base_revision_id),
      agent: args.agent as AgentReference,
      ...(args.options ? { options: args.options as JsonObject } : {}),
    }),
    regenerate_translation: args => service.regenerateTranslation(ctx, {
      previousOperationId: text(args.previous_operation_id), intentId: text(args.intent_id),
      sourceRevisionId: text(args.source_revision_id), targetBaseRevisionId: nullable(args.target_base_revision_id),
    }),
    get_translation_job: args => service.getTranslationJob(ctx, { operationId: text(args.operation_id) }),
    complete_translation: args => service.completeTranslation(ctx, {
      operationId: text(args.operation_id), result: contentOf(args.result as Args), usage: args.usage as TranslationUsage,
    }),
    accept_proposal: args => service.acceptProposal(ctx, { proposalId: text(args.proposal_id) }),
    reject_proposal: args => service.rejectProposal(ctx, { proposalId: text(args.proposal_id) }),
    get_proposal: args => service.getProposal(ctx, { proposalId: text(args.proposal_id) }),
    get_variant: args => service.getVariant(ctx, { postId: text(args.post_id), language: text(args.language) }),
    get_published: args => service.getPublished(ctx, args.post_id === undefined
      ? { language: text(args.language), slug: text(args.slug) }
      : { language: text(args.language), postId: text(args.post_id) }),
  }
  return {
    tools: Object.keys(tools),
    /** The tool result type is declared by the caller, as an MCP client would from the tool schema. */
    call<T = unknown>(tool: ToolCall): Promise<Result<T>> {
      const handler = tools[tool.name]
      if (!handler) throw new Error(`Unknown tool ${tool.name}`)
      return handler(tool.arguments) as Promise<Result<T>>
    },
  }
}

export function mcpEntryFor(service: Scriptum, ctx: Context): Entry {
  const entry = mcpEntry(service, ctx)
  const call = <T>(tool: ToolCall) => entry.call<T>(tool)
  return {
    createPost: (language, content) => call({ name: "create_post", arguments: { language, ...content } }),
    saveDraft: (post_id, language, expected_revision_id, content) =>
      call({ name: "save_draft", arguments: { post_id, language, expected_revision_id, ...content } }),
    submit: (post_id, language, revision_id) => call({ name: "submit_for_review", arguments: { post_id, language, revision_id } }),
    approve: (post_id, language, revision_id) => call({ name: "approve_revision", arguments: { post_id, language, revision_id } }),
    publish: (post_id, language, revision_id, expected_published_revision_id) =>
      call({ name: "publish_revision", arguments: { post_id, language, revision_id, expected_published_revision_id } }),
    requestTranslation: form => call({
      name: "request_translation",
      arguments: {
        post_id: form.post, source_language: form.from.language, source_revision_id: form.from.revision,
        target_language: form.to.language, target_base_revision_id: form.to.base, agent: form.agent,
        ...(form.options ? { options: form.options } : {}),
      },
    }),
    regenerate: (previous_operation_id, intent_id, source_revision_id, target_base_revision_id) =>
      call({ name: "regenerate_translation", arguments: { previous_operation_id, intent_id, source_revision_id, target_base_revision_id } }),
    job: operation_id => call({ name: "get_translation_job", arguments: { operation_id } }),
    complete: (operation_id, result, usage) => call({ name: "complete_translation", arguments: { operation_id, result, usage } }),
    accept: proposal_id => call({ name: "accept_proposal", arguments: { proposal_id } }),
    reject: proposal_id => call({ name: "reject_proposal", arguments: { proposal_id } }),
    proposal: proposal_id => call({ name: "get_proposal", arguments: { proposal_id } }),
    variant: (post_id, language) => call({ name: "get_variant", arguments: { post_id, language } }),
    published: (language, slug) => call({ name: "get_published", arguments: { language, slug } }),
    publishedById: (post_id, language) => call({ name: "get_published", arguments: { post_id, language } }),
  }
}
