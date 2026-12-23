import type { z } from "zod"
import type { Scriptum } from "../core/service.ts"
import { agentPorts } from "../core/agents/capability.ts"
import { AgentsCapabilityError } from "../core/agents/errors.ts"
import { hasCommunity } from "../core/community/capability.ts"
import { CommunityStoreRequiredError } from "../core/community/errors.ts"
import type { CommunityRunner } from "../core/community/types.ts"
import type { AgentScheduler, AgentsRunner, Context, Limits, Result } from "../core/types.ts"
import { effectiveLimits, inputJsonSchema, schemas } from "../core/validation.ts"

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

/** Explicit opt-in for the agent commands of 0.5.0. */
export type AgentAuthoringToolsOptions = AuthoringToolsOptions & { agents: true; schedules?: false }

/** Adds the schedule commands of 0.6.0 to the agent commands. */
export type AgentSchedulerAuthoringToolsOptions = AuthoringToolsOptions & { agents: true; schedules: true }

/** Explicit opt-in for contributors, comments and moderation of 0.7.0. */
export type CommunityAuthoringToolsOptions = AuthoringToolsOptions & { community: true }

/** Community and agent commands together. */
export type CommunityAgentAuthoringToolsOptions = AuthoringToolsOptions & { community: true; agents: true; schedules?: false }

/** Community, agent and schedule commands together. */
export type CommunityScheduledAuthoringToolsOptions = AuthoringToolsOptions & { community: true; agents: true; schedules: true }

type Kind = "read" | "write" | "idempotent-write"
/** Tools that a host must confirm with a person: they withdraw content, stop work or erase data. */
const DESTRUCTIVE = new Set(["unpublish", "archive_agent", "set_budget", "cancel_run", "purge_run", "cancel_agent_schedule", "erase_contributor", "withdraw_comment", "redact_comment"])

/**
 * Definitions of the authoring tools over the editorial commands. Host-only calls (`listEvents`,
 * `runDuePublications`, `runDueAgentSchedules`, `reapRuns`, `runDataRetention`, `recoverRetention`,
 * `advancePolicyVersion`, `eraseCommenter`, `isMediaReferenced`, `migrate`) are not tools: they have no user context.
 * With `agents: true` the Automation commands are added, with `schedules: true` those of agent schedules, and with
 * `community: true` those of contributors, comments and moderation; without them the set never grows, whatever the
 * service can do.
 */
export function createAuthoringTools(scriptum: Scriptum & AgentsRunner & AgentScheduler & CommunityRunner, options: CommunityScheduledAuthoringToolsOptions): AuthoringToolDescriptor[]
export function createAuthoringTools(scriptum: Scriptum & AgentsRunner & AgentScheduler, options: AgentSchedulerAuthoringToolsOptions & { community?: never }): AuthoringToolDescriptor[]
export function createAuthoringTools(scriptum: Scriptum & AgentsRunner & CommunityRunner, options: CommunityAgentAuthoringToolsOptions): AuthoringToolDescriptor[]
export function createAuthoringTools(scriptum: Scriptum & CommunityRunner, options: CommunityAuthoringToolsOptions & { agents?: never; schedules?: never }): AuthoringToolDescriptor[]
export function createAuthoringTools(scriptum: Scriptum & AgentsRunner, options: AgentAuthoringToolsOptions & { community?: never }): AuthoringToolDescriptor[]
export function createAuthoringTools(scriptum: Scriptum, options: AuthoringToolsOptions & { agents?: never; schedules?: never; community?: never }): AuthoringToolDescriptor[]
export function createAuthoringTools(
  scriptum: Scriptum | Scriptum & AgentsRunner | Scriptum & CommunityRunner, options: AuthoringToolsOptions & { agents?: boolean; schedules?: boolean; community?: boolean },
): AuthoringToolDescriptor[] {
  if (options.schedules === true && options.agents !== true) throw new AgentsCapabilityError("schedules_requires_agents")
  const ports = options.agents === true ? agentPorts(scriptum) : null
  if (options.agents === true && !ports) throw new AgentsCapabilityError("agents_capability_missing")
  if (options.schedules === true && !ports?.schedules) throw new AgentsCapabilityError("agent_scheduler_capability_missing")
  if (options.community === true && !hasCommunity(scriptum)) throw new CommunityStoreRequiredError()
  const input = schemas(effectiveLimits(options.limits), options.languages)
  const tool = <A>(
    name: string, title: string, description: string, schema: z.ZodType, kind: Kind,
    run: (context: Context, args: A) => Promise<Result<unknown>>,
  ): AuthoringToolDescriptor => ({
    name,
    title,
    description,
    inputSchema: inputJsonSchema(schema),
    annotations: { readOnlyHint: kind === "read", destructiveHint: DESTRUCTIVE.has(name), idempotentHint: kind !== "write", openWorldHint: false },
    authoring: true,
    // The service validates `args`; the cast only hands them over.
    call: (context, args) => run(context, args as A),
  })
  type I<K extends keyof typeof input> = z.input<(typeof input)[K]>
  const tools = [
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
  const runner = scriptum as AgentsRunner
  if (options.agents === true) tools.push(
    tool("create_skill", "Create skill", "Create a skill. Its versions hold reusable instructions; skills never grant access.", input.skill, "write", runner.createSkill),
    tool("create_skill_version", "Create skill version", "Add an immutable version after `expectedLatestNumber`.", input.skillVersion, "write", runner.createSkillVersion),
    tool("create_agent", "Create agent", "Create an agent without a current version.", input.agent, "write", runner.createAgent),
    tool("create_agent_version", "Create agent version", "Freeze instructions, skills, model capability, tools, autonomy and limits in an immutable version. It does not activate it.", input.agentVersion, "write", runner.createAgentVersion),
    tool("activate_agent_version", "Activate agent version", "Choose the version of future runs, naming the current one you saw (null the first time).", input.activateAgentVersion, "write", runner.activateAgentVersion),
    tool("archive_agent", "Archive agent", "Stop an agent for good: new runs are refused and its open runs end. Confirm with a person first.", input.archiveAgent, "write", runner.archiveAgent),
    tool("get_agent", "Get agent", "Read an agent and its current version ID.", input.agentRef, "read", runner.getAgent),
    tool("list_agents", "List agents", "List the agents of the organization.", input.agentList, "read", runner.listAgents),
    tool("get_agent_version", "Get agent version", "Read the frozen configuration of a version.", input.agentVersionRef, "read", runner.getAgentVersion),
    tool("list_skills", "List skills", "List the skills of the organization.", input.skillList, "read", runner.listSkills),
    tool("get_skill_version", "Get skill version", "Read the instructions and required tools of a skill version.", input.skillVersionRef, "read", runner.getSkillVersion),
    tool("set_budget", "Set budget", "Set the monthly ceiling in micros, naming the one you saw; null removes it. Lowering it stops runs: confirm with a person first.", input.budgetSet, "write", runner.setBudget),
    tool("get_budget", "Get budget", "Read the ceiling, settled and reserved micros of a UTC month.", input.budgetGet, "read", runner.getBudget),
    tool("start_run", "Start run", "Queue a run of an agent over one task; the same `intentId` returns the same run.", input.startRunTool, "idempotent-write", runner.startRun),
    tool("get_run", "Get run", "Read the history of a run; task input and approval arguments need the reads of its task.", input.runRef, "read", runner.getRun),
    tool("list_runs", "List runs", "List run metadata in the languages you may read.", input.runList, "read", runner.listRuns),
    tool("cancel_run", "Cancel run", "Cancel a run that has not ended, with its pending approvals. Confirm with a person first.", input.runRef, "write", runner.cancelRun),
    tool("decide_approval", "Decide approval", "Approve or deny one pending tool call. Requires a human decision.", input.approvalDecision, "write", runner.decideApproval),
    tool("purge_run", "Purge run content", "Erase the task input, approval arguments and memory of a finished run; proposals stay. Confirm with a person first.", input.runRef, "idempotent-write", runner.purgeRun),
    tool("claim_run", "Claim run", "Delegated workers: take the lease of a run and read its frozen task, tools and progress.", input.claimRun, "idempotent-write", runner.claimRun),
    tool("renew_lease", "Renew lease", "Delegated workers: extend the lease during a long external call.", input.renewLease, "idempotent-write", runner.renewLease),
    tool("reserve_step", "Reserve step", "Delegated workers: reserve budget before a model call and read the output tokens granted.", input.reserveStep, "idempotent-write", runner.reserveStep),
    tool("settle_step", "Settle step", "Delegated workers: report the usage of a model call; Scriptum computes the cost.", input.settleStep, "idempotent-write", runner.settleStep),
    tool("call_run_tool", "Call run tool", "Delegated workers: ask to run one tool call of the model.", input.callRunTool, "idempotent-write", runner.callRunTool),
    tool("record_tool_result", "Record tool result", "Delegated workers: conclude a host or MCP call with its status and size, never its output.", input.recordToolResult, "idempotent-write", runner.recordToolResult),
    tool("finish_run", "Finish run", "Delegated workers: end the run.", input.finishRun, "idempotent-write", runner.finishRun),
    tool("register_memory_write", "Register memory write", "Delegated workers: declare that conversation memory will be saved outside Scriptum.", input.registerMemoryWrite, "idempotent-write", runner.registerMemoryWrite),
  )
  const scheduler = scriptum as unknown as AgentScheduler
  if (options.schedules === true) tools.push(
    tool("create_agent_schedule", "Create agent schedule", "Start a run of a fixed agent version at every interval, in your name. The task names no revision: each run takes the current ones.", input.createAgentSchedule, "write", scheduler.createAgentSchedule),
    tool("cancel_agent_schedule", "Cancel agent schedule", "Stop a schedule for good and erase its task; the runs it started go on. Confirm with a person first.", input.agentScheduleRef, "idempotent-write", scheduler.cancelAgentSchedule),
    tool("resume_agent_schedule", "Resume agent schedule", "Reactivate a schedule suspended because its owner lost access; the owner stays the same.", input.agentScheduleRef, "write", scheduler.resumeAgentSchedule),
    tool("list_agent_schedules", "List agent schedules", "List schedule metadata, never the task, where you may read the whole task.", input.agentScheduleList, "read", scheduler.listAgentSchedules),
  )
  const people = scriptum as unknown as CommunityRunner
  if (options.community === true) tools.push(
    tool("create_contributor", "Create contributor", "Create a public profile that revisions can credit. Requires contributor.manage in *, and in the language of the bio.", input.createContributor, "write", people.createContributor),
    tool("update_contributor", "Update contributor", "Change the name, slug, actor link or avatar from `expectedVersion`; null unlinks or removes. Pages that show the contributor change at once.", input.updateContributor, "write", people.updateContributor),
    tool("localize_contributor", "Localize contributor", "Set the bio of one language; an empty bio removes it.", input.localizeContributor, "idempotent-write", people.localizeContributor),
    tool("archive_contributor", "Archive contributor", "Prevent new credits; the existing ones stay.", input.contributorRef, "idempotent-write", people.archiveContributor),
    tool("erase_contributor", "Erase contributor", "Erase the profile for good and take the contributor out of every public page. Confirm with a person first.", input.eraseContributor, "write", people.eraseContributor),
    tool("list_contributors", "List contributors", "List contributors in editorial scope, or in public scope those credited in a publication you may read. Pages may be short or empty: stop only at `cursor: null`.", input.listContributors, "read",
      (ctx, args) => people.listContributors(ctx, args as never)),
    tool("get_contributor", "Get contributor", "Read a contributor by ID (editorial) or by slug (public).", input.getContributor, "read",
      (ctx, args) => people.getContributor(ctx, args as never)),
    tool("set_comment_thread", "Open or close discussion", "Open or close the discussion of a post in one language, naming the status you saw.", input.setCommentThread, "write", people.setCommentThread),
    tool("create_comment", "Create comment", "Comment on a publication in your own name. Repeating the `requestId` with the same content returns the same comment.", input.createComment, "idempotent-write", people.createComment),
    tool("withdraw_comment", "Withdraw comment", "Take back your own comment and erase its content for good. Confirm with a person first.", input.withdrawComment, "write", people.withdrawComment),
    tool("list_comments", "List comments", "List the visible comments of a publication, in order of approval.", input.listComments, "read", people.listComments),
    tool("list_my_comments", "List my comments", "List your own comments that were not removed, in any state.", input.listMyComments, "read", people.listMyComments),
    tool("report_comment", "Report comment", "Report a visible comment to the moderators; one report per person.", input.reportComment, "idempotent-write", people.reportComment),
    tool("moderate_comment", "Moderate comment", "Approve or reject a comment from the state you saw; a rejection needs a reason. Requires a human decision.", input.moderateComment, "write", people.moderateComment),
    tool("redact_comment", "Redact comment", "Erase the content of a comment for good, with a reason. Confirm with a person first.", input.redactComment, "write", people.redactComment),
    tool("list_moderation_queue", "List moderation queue", "List comments to moderate in a language. Without `postId` you need the right over every post of the language.", input.listModerationQueue, "read", people.listModerationQueue),
    tool("get_comment_history", "Get comment history", "Read the decisions on a comment and the number of reports by reason.", input.commentRef, "read", people.getCommentHistory),
  )
  return tools
}
