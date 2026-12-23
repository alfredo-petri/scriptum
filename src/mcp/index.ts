import { z } from "zod"
import type { Scriptum } from "../core/service.ts"
import type { Context, Limits, Result } from "../core/types.ts"
import { defaultLimits, schemas } from "../core/validation.ts"

/** JSON Schema of a tool's arguments (draft 2020-12), always an object at the top level. */
export type ToolInputSchema = { type: "object"; [keyword: string]: unknown }

/**
 * One authoring tool, ready to mount on your own MCP server. Scriptum ships no transport and no SDK:
 * authenticate the MCP session in your host, build the trusted `Context`, then call `call(context, args)`.
 * Arguments are validated by the same service as every other channel.
 */
export interface AuthoringTool {
  name: string
  title: string
  description: string
  inputSchema: ToolInputSchema
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: false }
  call(context: Context, args: unknown): Promise<Result<unknown>>
}

export interface AuthoringToolsOptions {
  /** The same enabled languages and limits passed to `createScriptum`, so schemas match server validation. */
  languages: string[]
  limits?: Partial<Limits>
}

/** Additive descriptor of 0.5.0: every exported authoring tool carries the public authoring mark. */
export interface AuthoringToolDescriptor extends AuthoringTool {
  authoring: true
}

/** Explicit S3a opt-in; schedules are not part of 0.5.0. */
export type AgentAuthoringToolsOptions = AuthoringToolsOptions & { agents: true; schedules?: false }

type Kind = "read" | "write" | "idempotent-write"

/**
 * Definitions of the authoring tools over the editorial commands. Host-only calls (`listEvents`,
 * `runDuePublications`, `advancePolicyVersion`, `migrate`) are not tools: they have no user context.
 */
export function createAuthoringTools(scriptum: Scriptum, options: AuthoringToolsOptions & { agents?: never; schedules?: never }): AuthoringToolDescriptor[] {
  const input = schemas({ ...defaultLimits, ...options.limits }, options.languages)
  const tool = <A>(
    name: string, title: string, description: string, schema: z.ZodType, kind: Kind,
    run: (context: Context, args: A) => Promise<Result<unknown>>,
  ): AuthoringToolDescriptor => ({
    name,
    title,
    description,
    inputSchema: { ...z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }), type: "object" } as ToolInputSchema,
    annotations: { readOnlyHint: kind === "read", destructiveHint: name === "unpublish", idempotentHint: kind !== "write", openWorldHint: false },
    authoring: true,
    // The service validates `args`; the cast only hands them over.
    call: (context, args) => run(context, args as A),
  })
  type I<K extends keyof typeof input> = z.input<(typeof input)[K]>
  return [
    tool<I<"createPost">>("create_post", "Create post", "Create a post with its first draft in one language.", input.createPost, "write",
      (ctx, args) => scriptum.createPost(ctx, args as never)),
    tool<I<"saveDraft">>("save_draft", "Save draft", "Save a new draft from the revision you read (`expectedRevisionId`, or null for a new language).", input.saveDraft, "write",
      (ctx, args) => scriptum.saveDraft(ctx, args as never)),
    tool("submit_for_review", "Submit for review", "Move the current draft of a language to review.", input.revisionRef, "idempotent-write",
      (ctx, args) => scriptum.submitForReview(ctx, args as never)),
    tool("approve_revision", "Approve revision", "Approve the revision under review. Requires a human decision.", input.revisionRef, "idempotent-write",
      (ctx, args) => scriptum.approve(ctx, args as never)),
    tool("publish_revision", "Publish revision", "Publish an approved revision in its language, naming the publication you saw.", input.publish, "idempotent-write",
      (ctx, args) => scriptum.publish(ctx, args as never)),
    tool("schedule_publication", "Schedule publication", "Schedule an approved revision at a future instant with time zone.", input.schedule, "write", scriptum.schedulePublication),
    tool("cancel_schedule", "Cancel schedule", "Cancel an active schedule by ID.", input.cancel, "write", scriptum.cancelSchedule),
    tool("acknowledge_source", "Acknowledge source", "Create a draft acknowledging the current source revision.", input.acknowledge, "write", scriptum.acknowledgeSource),
    tool("unpublish", "Withdraw publication", "Remove the expected publication in this language and release the slug. Republishing needs a new draft, review and approval.", input.unpublish, "write", scriptum.unpublish),
    tool("restore_revision", "Restore revision", "Create a new draft with the content of an older revision of the same language.", input.restore, "write",
      (ctx, args) => scriptum.restoreRevision(ctx, args as never)),
    tool("request_translation", "Request translation", "Request a translation of the current source revision; equivalent requests converge.", input.translation, "idempotent-write",
      (ctx, args) => scriptum.requestTranslation(ctx, args as never)),
    tool("regenerate_translation", "Regenerate translation", "Request another translation on purpose, with a new intent ID.", input.regeneration, "idempotent-write",
      (ctx, args) => scriptum.regenerateTranslation(ctx, args as never)),
    tool("get_translation_job", "Get translation job", "Delegated executors: read the frozen source and configuration.", input.operationRef, "read",
      (ctx, args) => scriptum.getTranslationJob(ctx, args as never)),
    tool("complete_translation", "Complete translation", "Delegated executors: report the translated content and usage.", input.completion, "idempotent-write",
      (ctx, args) => scriptum.completeTranslation(ctx, args as never)),
    tool("accept_proposal", "Accept proposal", "Accept a pending proposal as a new draft. Requires a human decision.", input.proposalRef, "write",
      (ctx, args) => scriptum.acceptProposal(ctx, args as never)),
    tool("reject_proposal", "Reject proposal", "Reject a pending proposal. Requires a human decision.", input.proposalRef, "write",
      (ctx, args) => scriptum.rejectProposal(ctx, args as never)),
    tool("get_proposal", "Get proposal", "Read a proposal, its bases, result and decision.", input.proposalRef, "read",
      (ctx, args) => scriptum.getProposal(ctx, args as never)),
    tool("get_variant", "Get variant", "Read the current revision of one language, with the outdated signal.", input.variantRef, "read",
      (ctx, args) => scriptum.getVariant(ctx, args as never)),
    tool("list_variants", "List variants", "List the languages of a post you may read.", input.postRef, "read",
      (ctx, args) => scriptum.listVariants(ctx, args as never)),
    tool("compare_revisions", "Compare revisions", "Field and block differences between two revisions of one language.", input.compare, "read",
      (ctx, args) => scriptum.compareRevisions(ctx, args as never)),
    tool("get_published", "Get published", "Read the published revision of a language by post ID or slug.", input.published, "read",
      (ctx, args) => scriptum.getPublished(ctx, args as never)),
    tool("list_published", "List published", "List publications of a language, newest first publication first.", input.listPublished, "read",
      (ctx, args) => scriptum.listPublished(ctx, args as never)),
    tool("create_term", "Create term", "Create a category or tag with its first localization. A parent requires taxonomy.manage in * and must be an active category.", input.createTerm, "write", scriptum.createTerm),
    tool("localize_term", "Localize term", "Set the localized name, slug and description.", input.localizeTerm, "write", scriptum.localizeTerm),
    tool("move_term", "Move category", "Human only; requires taxonomy.manage in *. No cycles, archived parents or subtrees beyond three levels.", input.moveTerm, "write", scriptum.moveTerm),
    tool("archive_term", "Archive term", "Prevent new assignments without changing revisions.", input.termRef, "idempotent-write", scriptum.archiveTerm),
    tool("list_terms", "List terms", "List localized terms in editorial or public scope.", input.listTerms, "read", scriptum.listTerms),
    tool("register_media", "Register media", "Register a key that exists in the host media storage.", input.media, "idempotent-write",
      (ctx, args) => scriptum.registerMedia(ctx, args as never)),
    tool("get_media_usage", "Get media usage", "Revisions and publications that reference a media key.", input.media, "read",
      (ctx, args) => scriptum.getMediaUsage(ctx, args as never)),
  ]
}
