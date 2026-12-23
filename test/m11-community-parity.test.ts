import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import {
  CommunityStoreRequiredError, createScriptum, type AgentScheduler, type AgentsRunner, type CommunityRunner, type Context, type DueRunner, type Limits, type Result, type Scriptum, type Store,
} from "../src/index.ts"
import {
  createAuthoringTools, type AgentAuthoringToolsOptions, type AgentSchedulerAuthoringToolsOptions, type AuthoringTool, type AuthoringToolDescriptor, type AuthoringToolsOptions,
  type CommunityAgentAuthoringToolsOptions, type CommunityAuthoringToolsOptions, type CommunityScheduledAuthoringToolsOptions,
} from "../src/mcp/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import { community, createCommunityWorld, opened, readerActions, type Community, type CommunityWorld, type Service } from "./support/community.ts"
import { blocks, unwrap } from "./support/world.ts"

const languages = ["en", "pt-BR", "es"]
let w: CommunityWorld
let service: Service
let tools: AuthoringToolDescriptor[]
beforeAll(async () => {
  w = await createCommunityWorld({ instances: 1 })
  service = w.services[0]!
  tools = createAuthoringTools(service, { languages, community: true })
})
afterAll(async () => { expect(w.world.lockViolations).toEqual([]); await w?.close() })

const commands: Record<string, keyof CommunityRunner> = {
  create_contributor: "createContributor", update_contributor: "updateContributor", localize_contributor: "localizeContributor", archive_contributor: "archiveContributor",
  erase_contributor: "eraseContributor", list_contributors: "listContributors", get_contributor: "getContributor", set_comment_thread: "setCommentThread",
  create_comment: "createComment", withdraw_comment: "withdrawComment", list_comments: "listComments", list_my_comments: "listMyComments", report_comment: "reportComment",
  moderate_comment: "moderateComment", redact_comment: "redactComment", list_moderation_queue: "listModerationQueue", get_comment_history: "getCommentHistory",
}
type Args = Record<string, unknown>
type Channel = (ctx: Context, name: string, args: Args) => Promise<Result<unknown>>
const ui: Channel = (ctx, name, args) => (service[commands[name]!] as unknown as (ctx: Context, args: Args) => Promise<Result<unknown>>)(ctx, args)
const mcp = (set: AuthoringTool[]): Channel => (ctx, name, args) => set.find(tool => tool.name === name)!.call(ctx, args)

/** The same text with every ID and instant replaced by the order in which it appeared, so two organizations compare. */
function anonymous(value: unknown) {
  const seen = new Map<string, string>()
  return JSON.parse(JSON.stringify(value, (key, item: unknown) => {
    if (key === "cursor" && typeof item === "string") { const { s: _scope, ...position } = opened(item); return position }
    return item
  }).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, id => { if (!seen.has(id)) seen.set(id, `#${seen.size}`); return seen.get(id)! })
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "@")) as unknown
}

/** One life of a community through every command of a channel: answers, requests to the policy, events and rows. */
async function scenario(channel: Channel) {
  const c = await community(w)
  const answers: Record<string, unknown> = {}
  const since = w.world.policy.requests.length
  const step = async <T = Record<string, string>>(label: string, by: Context, name: string, args: Args) => {
    expect(answers, label).not.toHaveProperty([label])
    const result = await channel(by, name, args)
    answers[label] = result
    return (result.ok ? result.value : {}) as T
  }
  const [author, reader, moderator, nobody] = [c.person([...readerActions, "comment.publish"]), c.person(), c.moderator(), c.person([])]
  const agent: Context = { organizationId: c.org.id, actor: { id: c.org.executor.actor.id, kind: "agent" } }
  w.world.policy.grant(c.org.id, `actor:${agent.actor.id}`, ["comment.read", "comment.moderate", "publication.read", "contributor.read", "contributor.manage", "comment.create"], [...languages, "*"])
  const key = `img/${randomUUID()}`
  w.media.set(key, { mimeType: "image/png", bytes: 1 })
  unwrap(await service.registerMedia(c.editor, { key }))

  // Contributors.
  const { contributorId } = await step("contributor", c.editor, "create_contributor", { name: "Ana", slug: "ana", actorId: "someone", avatarMediaKey: key, language: "en", bio: "Bio" })
  await step("contributor.stale slug", c.editor, "create_contributor", { name: "Ana", slug: "ana" })
  await step("contributor.half bio", c.editor, "create_contributor", { name: "Ana", slug: "b", bio: "x" })
  await step("contributor.agent", agent, "create_contributor", { name: "Bot", slug: "bot" })
  await step("localize", c.editor, "localize_contributor", { contributorId, language: "pt-BR", bio: "Bio em português" })
  await step("get by id", c.editor, "get_contributor", { contributorId, language: "pt-BR" })
  await c.publish({ credits: [{ contributorId: contributorId!, role: "author" }] })
  await step("get by slug", agent, "get_contributor", { slug: "ana", language: "en" })
  await step("contributor.second", c.editor, "create_contributor", { name: "Bia", slug: "bia" })
  await step("list editorial", agent, "list_contributors", { language: "en", limit: 1 })
  await step("list public", agent, "list_contributors", { language: "en", scope: "public", limit: 1 })
  await step("update", c.editor, "update_contributor", { contributorId, expectedVersion: 1, name: "Ana S.", slug: "ana-s", actorId: null, avatarMediaKey: null })
  await step("get by new slug", agent, "get_contributor", { slug: "ana-s", language: "en" })
  await step("update.stale", c.editor, "update_contributor", { contributorId, expectedVersion: 1, name: "Old" })
  await step("archive", c.editor, "archive_contributor", { contributorId })
  await step("erase.without confirm", c.editor, "erase_contributor", { contributorId })
  await step("erase", c.editor, "erase_contributor", { contributorId, confirm: true })

  // Comments.
  const at = { postId: c.postId, language: "en" }
  const { commentId: parentId } = await step("comment", author, "create_comment", { ...at, requestId: "one", body: "Hi", displayName: "Leo" })
  await step("comment.again", author, "create_comment", { ...at, requestId: "one", body: "Hi", displayName: "Leo" })
  await step("comment.key conflict", author, "create_comment", { ...at, requestId: "one", body: "Other", displayName: "Leo" })
  const { commentId } = await step("comment.reply", reader, "create_comment", { ...at, requestId: "two", parentId, body: "Yes", displayName: "Bia" })
  await step("comment.agent", agent, "create_comment", { ...at, requestId: "x", body: "Hi", displayName: "Bot" })
  await step("queue.nobody", nobody, "list_moderation_queue", { language: "en" })
  await step("queue.language", moderator, "list_moderation_queue", { language: "en", limit: 1 })
  await step("moderate.no reason", moderator, "moderate_comment", { commentId, expectedState: "pending", decision: "reject" })
  await step("moderate", moderator, "moderate_comment", { commentId, expectedState: "pending", decision: "approve", note: "Fine" })
  await step("moderate.stale", moderator, "moderate_comment", { commentId, expectedState: "pending", decision: "approve" })
  await step("report", reader, "report_comment", { commentId: parentId, reason: "abuse" })
  await step("report.again", reader, "report_comment", { commentId: parentId, reason: "spam" })
  await step("queue.reported", moderator, "list_moderation_queue", { language: "en", postId: c.postId, state: "approved", reported: true })
  // The four cases of the queue: nobody, one post, the whole language and a policy that contradicts itself.
  const other = await c.publish()
  const [single, contradictory] = [c.person([]), c.moderator()]
  w.world.policy.grantPost(c.org.id, `actor:${single.actor.id}`, "comment.moderate", "en", c.postId)
  w.world.policy.denyPost(c.org.id, `actor:${contradictory.actor.id}`, "comment.moderate", other.postId)
  await c.comment(reader, { requestId: "three" })
  await c.comment(reader, { requestId: "four", postId: other.postId })
  await step("queue.single wide", single, "list_moderation_queue", { language: "en" })
  await step("queue.single post", single, "list_moderation_queue", { language: "en", postId: c.postId })
  await step("queue.contradictory", contradictory, "list_moderation_queue", { language: "en" })
  await step("queue.agent", agent, "list_moderation_queue", { language: "en" })
  await step("list", reader, "list_comments", { ...at, limit: 1 })
  await step("list all", agent, "list_comments", at)
  await step("mine", reader, "list_my_comments", { limit: 1 })
  await step("mine.post", reader, "list_my_comments", { postId: c.postId, language: "en" })
  await step("thread", moderator, "set_comment_thread", { ...at, status: "closed", expectedStatus: "open" })
  await step("thread.stale", moderator, "set_comment_thread", { ...at, status: "closed", expectedStatus: "open" })
  await step("comment.closed", reader, "create_comment", { ...at, requestId: "late", body: "Hi", displayName: "Leo" })
  await step("withdraw.stranger", reader, "withdraw_comment", { commentId: parentId, confirm: true })
  await step("withdraw.without confirm", author, "withdraw_comment", { commentId: parentId })
  await step("withdraw", author, "withdraw_comment", { commentId: parentId, confirm: true })
  await step("redact.without reason", moderator, "redact_comment", { commentId, confirm: true })
  await step("redact", moderator, "redact_comment", { commentId, reason: "legal", confirm: true })
  await step("history", moderator, "get_comment_history", { commentId })
  await step("history.agent", agent, "get_comment_history", { commentId: parentId })
  const rows = async (table: string, order: string) => w.world.db.fresh(`SELECT to_jsonb(t) - '{request_hash}'::text[] AS row FROM ${table} t WHERE organization_id = $1 ORDER BY ${order}`, [c.org.id])
  return anonymous({
    answers, requests: w.world.policy.requests.slice(since).map(({ policyVersion: _version, ...request }) => request),
    events: await w.world.db.fresh("SELECT type, data FROM scriptum_events WHERE organization_id = $1 ORDER BY position", [c.org.id]),
    comments: await rows("scriptum_comments", "created_at"), decisions: await rows("scriptum_comment_decisions", "created_at"), reports: await rows("scriptum_comment_reports", "created_at"),
    threads: await rows("scriptum_comment_threads", "language, status"), contributors: await rows("scriptum_contributors", "created_at"), bios: await rows("scriptum_contributor_bios", "language"),
  }) as { answers: Record<string, Result<unknown>> }
}
/** PostgreSQL prints instants with its own offset, so rows are compared without them. */
const comparable = (trace: unknown) => JSON.parse(JSON.stringify(trace).replace(/\d{4}-\d\d-\d\d[T ][\d:.]+(\+00:00|\+00)/g, "@")) as unknown

it("M11: UI and MCP give the same answers, effects and requests to the policy in the 17 commands", async () => {
  const viaUi = await scenario(ui)
  expect(comparable(await scenario(mcp(tools)))).toEqual(comparable(viaUi))
  const outcomes = Object.fromEntries(Object.entries(viaUi.answers).map(([label, result]) => [label, result.ok ? "ok" : result.error.code]))
  expect(Object.entries(outcomes).filter(([, outcome]) => outcome !== "ok")).toEqual(Object.entries({
    "contributor.stale slug": "conflict", "contributor.half bio": "invalid_input", "contributor.agent": "access_denied", "update.stale": "conflict", "erase.without confirm": "invalid_input",
    "comment.key conflict": "key_conflict", "comment.agent": "access_denied", "queue.nobody": "access_denied", "moderate.no reason": "invalid_input", "moderate.stale": "conflict",
    "queue.single wide": "access_denied", "queue.contradictory": "access_denied", "thread.stale": "conflict", "comment.closed": "conflict", "withdraw.stranger": "access_denied",
    "withdraw.without confirm": "invalid_input", "redact.without reason": "invalid_input",
  }))
  const value = (label: string) => (viaUi.answers[label] as { value: { items: object[] } }).value
  const own = ["approvedAt", "body", "commentId", "createdAt", "displayName", "language", "onRevisionId", "parentId", "postId", "state"]
  expect(Object.keys(value("mine").items[0]!).sort()).toEqual(own)
  expect(Object.keys(value("queue.language").items[0]!).sort()).toEqual([...own, "reportCount", "reportReasons"].sort())
  expect(Object.keys(value("history")).sort()).toEqual(["authorErased", "commentId", "decisions", "language", "postId", "removal", "reportsByReason", "state"])
  expect(value("update")).toHaveProperty("removedMediaKey")
  expect(value("erase")).toHaveProperty("removedMediaKey")
})

it.each([
  ["create_contributor", "avatarMediaKey"], ["update_contributor", "slug"], ["localize_contributor", "bio"], ["archive_contributor", "contributorId"], ["erase_contributor", "confirm"],
  ["list_contributors", "scope"], ["get_contributor", "slug"], ["set_comment_thread", "status"], ["create_comment", "parentId"], ["withdraw_comment", "confirm"], ["list_comments", "limit"],
  ["list_my_comments", "postId"], ["report_comment", "reason"], ["moderate_comment", "decision"], ["redact_comment", "reason"], ["list_moderation_queue", "reported"], ["get_comment_history", "commentId"],
])("M11: dropping an argument in %s (%s) breaks parity", async (name, key) => {
  const mutant = tools.map(tool => tool.name !== name ? tool : {
    ...tool, call: (ctx: Context, args: unknown) => { const { [key]: _ignored, ...rest } = args as Args; return tool.call(ctx, rest) },
  })
  const broken = await scenario(mcp(mutant)).then(comparable, () => "stopped")
  expect(broken).not.toEqual(comparable(await scenario(ui)))
})

it("M11: the 17 tools carry the authoring mark, exact annotations and the limits of the host; the host calls are not tools", () => {
  const limits: Partial<Limits> = { commentBody: 50, displayName: 10, contributorBio: 70, moderationNote: 30, pageSize: 40 }
  const set = createAuthoringTools(service, { languages: ["en"], limits, community: true })
  const added = set.slice(29)
  expect(added.map(tool => tool.name)).toEqual(Object.keys(commands))
  expect(set.every(tool => tool.authoring === true)).toBe(true)
  const named = (test: (tool: AuthoringTool) => boolean) => added.filter(test).map(tool => tool.name).sort()
  expect(named(tool => tool.annotations.readOnlyHint)).toEqual(["get_comment_history", "get_contributor", "list_comments", "list_contributors", "list_moderation_queue", "list_my_comments"])
  expect(named(tool => tool.annotations.destructiveHint)).toEqual(["erase_contributor", "redact_comment", "withdraw_comment"])
  const schema = (name: string) => added.find(tool => tool.name === name)!.inputSchema as unknown as { type: string; required: string[]; properties: Record<string, object> }
  for (const { name } of added) expect(schema(name).type).toBe("object")
  for (const name of ["erase_contributor", "redact_comment", "withdraw_comment"]) { expect(schema(name).required).toContain("confirm"); expect(schema(name).properties.confirm).toMatchObject({ const: true }) }
  expect(schema("create_comment").properties).toMatchObject({ body: { maxLength: 50 }, displayName: { maxLength: 10 }, language: { enum: ["en"] } })
  expect(schema("moderate_comment").properties.note).toMatchObject({ maxLength: 30 })
  expect(schema("list_comments").properties.limit).toMatchObject({ maximum: 40, default: 20 })
  expect(schema("list_moderation_queue").properties).toHaveProperty("postId")
  expect(schema("list_moderation_queue").required).toEqual(["language"])
  expect(set.map(tool => tool.name).filter(name => /eras.*commenter|media_referenced/.test(name))).toEqual([])
})

type Full = Scriptum & DueRunner & AgentsRunner & AgentScheduler & CommunityRunner
it("M11/M14: each opt-in adds its own set, by variable, needs its capability, and none ever falls into the legacy call", () => {
  const full = service as Full
  const limits: Partial<Limits> = { title: 40 }
  const plain: AuthoringToolsOptions = { languages, limits }
  const agents: AgentAuthoringToolsOptions = { ...plain, agents: true }
  const agentsOnly: AgentAuthoringToolsOptions = { ...plain, agents: true, schedules: false }
  const scheduled: AgentSchedulerAuthoringToolsOptions = { ...plain, agents: true, schedules: true }
  const people: CommunityAuthoringToolsOptions = { ...plain, community: true }
  const peopleAgents: CommunityAgentAuthoringToolsOptions = { ...plain, community: true, agents: true }
  const peopleAgentsOnly: CommunityAgentAuthoringToolsOptions = { ...plain, community: true, agents: true, schedules: false }
  const everything: CommunityScheduledAuthoringToolsOptions = { ...plain, community: true, agents: true, schedules: true }
  const names = (set: AuthoringToolDescriptor[]) => set.map(tool => tool.name)
  const legacy = names(createAuthoringTools(full, plain))
  expect(legacy).toHaveLength(29)
  const s3a = names(createAuthoringTools(full, agents)).slice(29)
  const s3b = names(createAuthoringTools(full, scheduled)).slice(29 + s3a.length)
  expect([s3a.length, s3b.length]).toEqual([27, 4])
  const s4 = Object.keys(commands)
  expect(names(createAuthoringTools(full, agentsOnly))).toEqual([...legacy, ...s3a])
  expect(names(createAuthoringTools(full, people))).toEqual([...legacy, ...s4])
  for (const options of [peopleAgents, peopleAgentsOnly]) expect(names(createAuthoringTools(full, options))).toEqual([...legacy, ...s3a, ...s4])
  expect(names(createAuthoringTools(full, everything))).toEqual([...legacy, ...s3a, ...s3b, ...s4])

  // @ts-expect-error an opt-in is not part of the 0.4 options
  const bad: AuthoringToolsOptions = { languages, limits, community: true }
  void bad
  void (() => {
    const [bare, withCommunity, withAgents, withBoth] = [full as Scriptum, full as Scriptum & CommunityRunner, full as Scriptum & AgentsRunner, full as Scriptum & AgentsRunner & CommunityRunner]
    createAuthoringTools(withCommunity, people)
    createAuthoringTools(withBoth, peopleAgents)
    // @ts-expect-error the service does not have CommunityRunner
    createAuthoringTools(bare, people)
    // @ts-expect-error the service does not have CommunityRunner
    createAuthoringTools(bare, { languages, community: true })
    // @ts-expect-error the service does not have CommunityRunner
    createAuthoringTools(withAgents, peopleAgents)
    // @ts-expect-error the service does not have AgentsRunner
    createAuthoringTools(withCommunity, peopleAgents)
    // @ts-expect-error the service does not have AgentsRunner
    createAuthoringTools(withCommunity, everything)
    // @ts-expect-error the service does not have AgentScheduler
    createAuthoringTools(withBoth, everything)
    // @ts-expect-error the service does not have AgentScheduler
    createAuthoringTools(withAgents, scheduled)
    // @ts-expect-error schedules need agents
    createAuthoringTools(full, { ...plain, community: true, schedules: true })
  })
  const refusal = (work: () => unknown) => { try { work(); return null } catch (error) { return error as Error & { code: string } } }
  const legacyStore: Store = { transaction: createPostgresStore({ pool: w.world.db.pool() }).transaction }
  const withoutStore = createScriptum({ store: legacyStore, policy: w.world.policy, blocks, languages }) as Full
  for (const target of [withoutStore, { ...service } as Full, { createComment: service.createComment } as never]) {
    const error = refusal(() => createAuthoringTools(target, people))
    expect(error).toBeInstanceOf(CommunityStoreRequiredError)
    expect(error!.code satisfies string).toBe("community_store_required")
  }
  const literal: "community_store_required" = new CommunityStoreRequiredError().code
  void literal
  expect(names(createAuthoringTools(withoutStore, plain))).toEqual(legacy)
  expect(refusal(() => createAuthoringTools(full, { ...plain, community: true, schedules: true } as never))!.code).toBe("schedules_requires_agents")
})

it("M11: an authoring tool of the community cannot become a tool of an agent", async () => {
  const c: Community = await community(w)
  const described = tools.find(tool => tool.name === "moderate_comment")!
  const agents = createScriptum({
    store: createPostgresStore({ pool: w.world.db.pool() }), policy: w.world.policy, blocks, languages,
    agents: {
      enabled: true, models: { describe: async () => ({ provider: "p", modelId: "m", maxOutputTokens: 100, pricing: { inputMicrosPerMillion: 1, outputMicrosPerMillion: 1 } }) },
      tools: { describe: async ({ toolId }) => ({ toolId, source: "host", effect: "external", description: described.description, inputSchema: described.inputSchema as never, authoring: described.authoring }) },
    },
  })
  w.world.policy.grant(c.org.id, `actor:${c.editor.actor.id}`, ["agent.manage"], ["*"])
  const { agentId } = unwrap(await agents.createAgent(c.editor, { key: "a", name: "A" }))
  const result = await agents.createAgentVersion(c.editor, {
    agentId, expectedLatestNumber: 0, instructions: "", skillVersionIds: [], model: { capability: "quality" }, tools: ["host:moderate_comment"], autonomy: "propose", outputs: ["revision"],
  })
  expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } })
})
