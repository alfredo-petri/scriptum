import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"
import type { CommunityRunner, Context, PolicyAction, Result } from "../src/index.ts"
import { createAuthoringTools, type AuthoringTool } from "../src/mcp/index.ts"
import { code, community, createCommunityWorld, paths, readerActions, refusal, type Community, type CommunityWorld, type Service } from "./support/community.ts"
import { unwrap } from "./support/world.ts"

let w: CommunityWorld
let service: Service
let tools: AuthoringTool[]
beforeAll(async () => {
  w = await createCommunityWorld({ instances: 1 })
  service = w.services[0]!
  tools = createAuthoringTools(service, { languages: ["en", "pt-BR", "es"], community: true })
})
beforeEach(() => { w.settings.clear() })
afterAll(async () => { expect(w.world.lockViolations).toEqual([]); await w?.close() })

type Name = Exclude<keyof CommunityRunner, "eraseCommenter" | "isMediaReferenced">
type Args = Record<string, unknown>
interface Row {
  /** Who runs it, the permissions it takes and the languages where the policy is asked. */
  actions: PolicyAction[]
  human: boolean
  args(c: Community, ids: Ids): Args
  /** Input refused before anybody is asked. */
  invalid: [Args, string]
  /** Settings of an organization that refuse the valid input, and the path they refuse. */
  effective?: [object, string]
  /** What the command does, in order, when it works: settings, policy requests and store calls until the first lock or row read of the work. */
  order: string[]
  /** Answer for an unknown ID when the policy allows, and when it refuses. */
  unknown?: [string, string]
}
interface Ids { contributorId: string; pending: string; approved: string }

const text = (length: number) => "x".repeat(length)
const rows: Record<Name, Row> = {
  createContributor: {
    actions: ["contributor.manage"], human: true, args: () => ({ name: "Ana", slug: `s-${randomUUID()}`, language: "en", bio: "Bio" }), invalid: [{ bio: undefined }, "bio"],
    effective: [{ limits: { contributorName: 2 } }, "name"], order: ["settings", "contributor.manage *", "contributor.manage en", "lockContributors"],
  },
  updateContributor: {
    actions: ["contributor.manage"], human: true, args: (_, { contributorId }) => ({ contributorId, expectedVersion: 1, name: "Bia" }), invalid: [{ avatarMediaKey: "a b" }, "avatarMediaKey"],
    effective: [{ limits: { contributorName: 2 } }, "name"], order: ["settings", "contributor.manage *", "getContributor", "lockContributors"], unknown: ["not_found", "access_denied"],
  },
  localizeContributor: {
    actions: ["contributor.manage"], human: true, args: (_, { contributorId }) => ({ contributorId, language: "en", bio: "Bio" }), invalid: [{ language: "fr" }, "language"],
    effective: [{ limits: { contributorBio: 2 } }, "bio"], order: ["settings", "contributor.manage en", "getContributor", "lockContributors"], unknown: ["not_found", "access_denied"],
  },
  archiveContributor: {
    actions: ["contributor.manage"], human: true, args: (_, { contributorId }) => ({ contributorId }), invalid: [{ language: "en" }, ""],
    order: ["settings", "contributor.manage *", "getContributor", "lockContributors"], unknown: ["not_found", "access_denied"],
  },
  eraseContributor: {
    actions: ["contributor.manage"], human: true, args: (_, { contributorId }) => ({ contributorId, confirm: true }), invalid: [{ confirm: undefined }, "confirm"],
    order: ["contributor.manage *", "getContributor", "lockContributors"], unknown: ["not_found", "access_denied"],
  },
  listContributors: {
    actions: ["contributor.read"], human: false, args: () => ({ language: "en" }), invalid: [{ language: undefined }, "language"], order: ["settings", "contributor.read en", "listContributors"],
  },
  getContributor: {
    actions: ["contributor.read"], human: false, args: (_, { contributorId }) => ({ contributorId, language: "en" }), invalid: [{ language: "fr" }, ""],
    order: ["settings", "contributor.read en", "getContributor"], unknown: ["not_found", "access_denied"],
  },
  setCommentThread: {
    actions: ["comment.moderate"], human: true, args: c => ({ postId: c.postId, language: "en", status: "closed", expectedStatus: "open" }), invalid: [{ status: "x" }, "status"],
    order: ["settings", "comment.moderate en post", "lockPost"], unknown: ["not_found", "access_denied"],
  },
  createComment: {
    actions: ["comment.create", "publication.read"], human: true, args: c => ({ postId: c.postId, language: "en", requestId: randomUUID(), body: "Hello", displayName: "Leo" }), invalid: [{ body: " \n " }, "body"],
    effective: [{ limits: { commentBody: 2 } }, "body"], order: ["settings", "comment.create en post", "publication.read en post", "lockCommenter", "findCommentByRequest", "comment.publish en post", "lockCommenter", "lockPost"],
    unknown: ["not_found", "access_denied"],
  },
  withdrawComment: {
    actions: ["comment.withdraw"], human: true, args: (_, { pending }) => ({ commentId: pending, confirm: true }), invalid: [{ confirm: false }, "confirm"],
    order: ["getComment", "comment.withdraw en post", "lockCommenter", "getComment"], unknown: ["not_found", "not_found"],
  },
  listComments: {
    actions: ["comment.read", "publication.read"], human: false, args: c => ({ postId: c.postId, language: "en" }), invalid: [{ limit: 0 }, "limit"],
    order: ["settings", "comment.read en post", "publication.read en post", "getPublication", "listPublicComments"], unknown: ["not_found", "access_denied"],
  },
  listMyComments: {
    actions: ["comment.read.own"], human: true, args: c => ({ postId: c.postId, language: "en" }), invalid: [{ limit: 101 }, "limit"], order: ["comment.read.own en post", "listMyComments"], unknown: ["ok", "access_denied"],
  },
  reportComment: {
    actions: ["comment.report", "publication.read"], human: true, args: (_, { approved }) => ({ commentId: approved, reason: "spam" }), invalid: [{ reason: "rude" }, "reason"],
    order: ["settings", "getComment", "comment.report en post", "publication.read en post", "lockCommenter", "getComment"], unknown: ["not_found", "not_found"],
  },
  moderateComment: {
    actions: ["comment.moderate"], human: true, args: (_, { pending }) => ({ commentId: pending, expectedState: "pending", decision: "approve", note: "Fine" }), invalid: [{ decision: "reject" }, "reason"],
    effective: [{ limits: { moderationNote: 2 } }, "note"], order: ["settings", "getComment", "comment.moderate en post", "getComment"], unknown: ["not_found", "not_found"],
  },
  redactComment: {
    actions: ["comment.moderate"], human: true, args: (_, { pending }) => ({ commentId: pending, reason: "legal", confirm: true }), invalid: [{ reason: undefined }, "reason"],
    order: ["settings", "getComment", "comment.moderate en post", "getComment"], unknown: ["not_found", "not_found"],
  },
  listModerationQueue: {
    actions: ["comment.moderate"], human: false, args: () => ({ language: "en" }), invalid: [{ state: "removed" }, "state"], order: ["settings", "comment.moderate en", "listModerationQueue", "comment.moderate en post"],
  },
  getCommentHistory: {
    actions: ["comment.moderate"], human: false, args: (_, { pending }) => ({ commentId: pending }), invalid: [{ commentId: "x" }, "commentId"],
    order: ["settings", "getComment", "comment.moderate en post", "getComment"], unknown: ["not_found", "not_found"],
  },
}
const names = Object.keys(rows) as Name[]
const snake = (name: string) => name.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)
const channels: Record<string, (name: Name, ctx: Context, args: Args) => Promise<Result<unknown>>> = {
  UI: (name, ctx, args) => (service[name] as (ctx: Context, args: unknown) => Promise<Result<unknown>>)(ctx, args),
  MCP: (name, ctx, args) => tools.find(tool => tool.name === snake(name))!.call(ctx, args),
}
const cases = names.flatMap(name => Object.keys(channels).map(channel => [name, channel] as const))

async function prepare(name: Name) {
  const c = await community(w)
  const row = rows[name]
  const by = c.person([...row.actions, ...(name === "createComment" ? ["comment.publish" as const] : [])], ["en", "*"])
  w.world.policy.grant(c.org.id, `actor:${by.actor.id}`, ["comment.create", "publication.read"], ["en"])
  const contributorId = unwrap(await service.createContributor(c.editor, { name: "Ana", slug: "ana" })).contributorId
  const pending = (await c.comment(name === "withdrawComment" ? by : c.person())).commentId
  const approved = await c.approved()
  const denied = async () => { await w.world.policy.revoke(c.org.id, `actor:${by.actor.id}`, row.actions, ["en", "*"]) }
  return { c, row, by, denied, args: row.args(c, { contributorId, pending, approved }) }
}
/** What a call consults, in order: the settings, the policy and the store. */
async function observed(c: Community, work: () => Promise<Result<unknown>>) {
  const seen: string[] = []
  const { policy } = w.world
  const authorize = policy.authorize.bind(policy)
  const settings = w.settings.get(c.org.id)
  w.settings.set(c.org.id, () => { seen.push("settings"); return typeof settings === "function" ? settings() : settings ?? null })
  policy.authorize = request => { seen.push(`${request.action} ${request.language}${request.postId ? " post" : ""}`); return authorize(request) }
  w.world.before = method => { if (!/PolicyVersion/.test(method)) seen.push(method) }
  try { return { result: await work(), seen } } finally {
    w.world.before = undefined
    policy.authorize = authorize
    if (settings === undefined) w.settings.delete(c.org.id)
    else w.settings.set(c.org.id, settings)
  }
}
const footprint = async (c: Community) => JSON.stringify(await Promise.all(["comments", "comment_threads", "comment_decisions", "comment_reports", "contributors", "contributor_bios", "events"].map(table =>
  w.world.db.fresh(`SELECT to_jsonb(t) FROM scriptum_${table} t WHERE organization_id = $1 ORDER BY 1`, [c.org.id]))))

it.each(cases)("M09: %s through %s checks input, person, settings, limits, policy and state in that order", async (name, channel) => {
  const { c, row, by, denied, args } = await prepare(name)
  const call = (ctx: Context, input: Args) => observed(c, () => channels[channel]!(name, ctx, input))
  const invalid = { ...args, ...row.invalid[0] }
  const delegated: Context = { ...by, delegationId: "d" }
  const agent: Context = { ...by, actor: { ...by.actor, kind: "agent" } }
  const before = await footprint(c)
  const readsSettings = row.order[0] === "settings"

  // 1. The input that needs no settings, whoever asks and whatever the ID.
  for (const ctx of [by, delegated, agent]) {
    const { result, seen } = await call(ctx, invalid)
    expect(refusal(result).code).toBe("invalid_input")
    if (row.invalid[1]) expect(paths(result)).toContain(row.invalid[1])
    expect(seen).toEqual([])
  }
  // 2. The person, before the settings, which here would even throw.
  w.settings.set(c.org.id, { moderation: "none" as never })
  for (const ctx of row.human ? [delegated, agent] : [delegated]) {
    const { result, seen } = await call(ctx, args)
    expect(code(result)).toBe("access_denied")
    expect(seen).toEqual([])
  }
  // 3. The settings, before the policy and any read.
  if (readsSettings) {
    w.world.telemetry.length = 0
    const wrong = await observed(c, async () => {
      await expect(channels[channel]!(name, by, args)).rejects.toMatchObject({ name: "CommunitySettingsError", code: "community_settings_invalid", issues: [{ path: "moderation", message: expect.any(String) }] })
      return { ok: true, value: null }
    })
    expect(wrong.seen).toEqual(["settings"])
    w.settings.set(c.org.id, () => Promise.reject(new Error("down")))
    const down = await call(by, args)
    expect(refusal(down.result)).toMatchObject({ code: "unavailable", retryable: true })
    expect(down.seen).toEqual(["settings"])
    expect(w.world.telemetry.map(event => [event.command, event.outcome])).toEqual([[name, "internal_error"], [name, "unavailable"]])
  }
  // 4. The limits of the organization, before the policy; only a new comment waits for the policy and its request.
  if (row.effective) {
    w.settings.set(c.org.id, row.effective[0])
    const { result, seen } = await call(by, args)
    expect(paths(result)).toEqual([row.effective[1]])
    expect(seen).toEqual(name === "createComment" ? row.order.slice(0, 5) : ["settings"])
  }
  w.settings.delete(c.org.id)
  expect(await footprint(c)).toBe(before)

  // 5. The policy, then the state.
  const allowed = await call(by, args)
  expect(allowed.result.ok, JSON.stringify(allowed.result)).toBe(true)
  expect(allowed.seen.slice(0, row.order.length)).toEqual(row.order)
  const id = ["contributorId", "commentId", "postId"].find(key => key in args)
  const missing = { ...args, ...(id ? { [id]: randomUUID() } : {}), ...("requestId" in args ? { requestId: randomUUID() } : {}) }
  const answer = (result: Result<unknown>) => result.ok ? "ok" : result.error.code
  if (row.unknown) expect(answer((await call(by, missing)).result)).toBe(row.unknown[0])
  await denied()
  const refused = await call(by, args)
  if (row.unknown) expect(answer((await call(by, missing)).result)).toBe(row.unknown[1])
  if (name !== "withdrawComment") {
    const first = row.order.findIndex(step => step.includes("."))
    expect([code(refused.result), refused.seen]).toEqual(["access_denied", row.order.slice(0, first + 1)])
  }
})

it.each(cases.filter(([name]) => !rows[name].human))("M10: an agent without a delegation reads through %s (%s) when the policy allows", async (name, channel) => {
  const { by, args, denied } = await prepare(name)
  const agent: Context = { ...by, actor: { ...by.actor, kind: "agent" } }
  expect((await channels[channel]!(name, agent, args)).ok).toBe(true)
  await denied()
  expect(code(await channels[channel]!(name, agent, args))).toBe("access_denied")
})

it("M09: whoever is not the author learns nothing from a withdrawal, and the policy decides before the state is told", async () => {
  const c = await community(w)
  const author = c.person()
  const [standing, removed] = [(await c.comment(author)).commentId, (await c.comment(author)).commentId]
  unwrap(await service.withdrawComment(author, { commentId: removed, confirm: true }))
  const withdraw = (ctx: Context, commentId: string) => observed(c, () => service.withdrawComment(ctx, { commentId, confirm: true }))
  const answers = await Promise.all([withdraw(c.person(), standing)])
  answers.push(await withdraw(c.person(), removed))
  expect(new Set(answers.map(({ result }) => JSON.stringify(refusal(result)))).size).toBe(1)
  for (const { seen } of answers) expect(seen).toEqual(["getComment"])
  expect(code((await withdraw(author, removed)).result)).toBe("conflict")
  await w.world.policy.revoke(c.org.id, `actor:${author.actor.id}`, ["comment.withdraw"], ["en"])
  for (const commentId of [standing, removed]) {
    const { result, seen } = await withdraw(author, commentId)
    expect([code(result), seen]).toEqual(["access_denied", ["getComment", "comment.withdraw en post"]])
  }
})

it("M09: without a language, my comments come only from the languages where I may read them, now", async () => {
  const c = await community(w)
  const author = c.person()
  const en = (await c.comment(author)).commentId
  const pt = (await c.comment(author, { language: "pt-BR" })).commentId
  const mine = async () => unwrap(await service.listMyComments(author, {})).items.map(item => item.commentId).sort()
  expect(await mine()).toEqual([en, pt].sort())
  await w.world.policy.revoke(c.org.id, `actor:${author.actor.id}`, ["comment.read.own"], ["en"])
  expect(await mine()).toEqual([pt])
  expect(code(await service.listMyComments(author, { language: "en" }))).toBe("access_denied")
})

it("M09: every field of a comment is checked before a person is, in both channels", async () => {
  const c = await community(w)
  const delegated: Context = { ...c.person(readerActions), delegationId: "d" }
  const valid = { postId: c.postId, language: "en", requestId: "r", body: "Hi", displayName: "Leo" }
  const wrong: [Args, string][] = [
    [{ requestId: "" }, "requestId"], [{ requestId: "  " }, "requestId"], [{ requestId: text(201) }, "requestId"], [{ requestId: "a\u0000" }, "requestId"], [{ body: "" }, "body"], [{ body: "a\u0007" }, "body"], [{ body: text(5_001) }, "body"],
    [{ displayName: " " }, "displayName"], [{ displayName: "a\nb" }, "displayName"], [{ displayName: text(101) }, "displayName"], [{ language: "fr" }, "language"], [{ parentId: "x" }, "parentId"], [{ authorId: "someone" }, ""],
  ]
  for (const [fields, path] of wrong) for (const channel of Object.values(channels)) {
    const { result, seen } = await observed(c, () => channel("createComment", delegated, { ...valid, ...fields }))
    expect(paths(result), JSON.stringify(fields)).toEqual([path])
    expect(seen).toEqual([])
  }
})
