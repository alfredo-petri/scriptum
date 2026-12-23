import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"
import { COMMUNITY_STORE, CommunityStoreRequiredError, createScriptum, type CommunitySettings, type Context, type Store } from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import { createAgentsWorld, fixture } from "./support/agents.ts"
import { code, community, count, createCommunityWorld, follow, paths, refusal, rowOf, type Community, type CommunityWorld, type Service } from "./support/community.ts"
import { blocks, content, unwrap } from "./support/world.ts"

let w: CommunityWorld
let service: Service
beforeAll(async () => { w = await createCommunityWorld({ instances: 1 }); service = w.services[0]! })
beforeEach(() => { w.settings.clear() })
afterAll(async () => { expect(w.world.lockViolations).toEqual([]); await w?.close() })

function instance(options: object = {}, store: Store = createPostgresStore({ pool: w.world.db.pool() })) {
  return createScriptum({
    store, policy: w.world.policy, blocks, languages: ["en", "pt-BR", "es"], media: { stat: async ({ key }) => w.media.get(key) ?? null },
    telemetry: { record: event => { w.world.telemetry.push(event) } }, ...options,
  }) as Service
}
const comment = (c: Community, by: Context, fields: object = {}, on = service) =>
  on.createComment(by, { postId: c.postId, language: "en", requestId: randomUUID(), body: "Hello", displayName: "Leo", ...fields })

it("M16: wrong options of the host never start the service", () => {
  const store = { transaction: () => { throw new Error("The store was opened") } } as unknown as Store
  const full = { ...createPostgresStore({ pool: { connect: () => { throw new Error("The database was opened") } } as never }) }
  const wrong: object[] = [
    ...[{ enabled: "yes" }, { credits: { enabled: 1 } }, { credits: true }, { threadDefault: "ajar" }, { moderation: "post" }, { replies: "two" }, { rejectedParentReplies: "shown" }, { creditRoles: [] }, { creditRoles: ["Author"] },
      { creditRoles: ["a b"] }, { unknown: 1 }, { limits: { commentBody: 10 } }].map(options => ({ community: options })),
    ...["contributorName", "contributorBio", "creditsPerRevision", "commentBody", "displayName", "moderationNote", "commentsPerAuthorPending", "eraseBatch"].flatMap((name, index) => {
      const top = [1_000, 20_000, 1_000, 50_000, 1_000, 10_000, 1_000, 500][index]!
      return [0, -1, 1.5, "10", top + 1].map(value => ({ limits: { [name]: value } }))
    }),
    { avatarImageTypes: [] }, { avatarImageTypes: "image/*" }, { avatarImageTypes: ["image"] }, { avatarImageTypes: ["*/*", 1] }, { communitySettings: {} },
  ]
  for (const options of wrong) expect(() => instance(options, full), JSON.stringify(options)).toThrow(/community|limits|avatarImageTypes/i)
  const top = { contributorName: 1_000, contributorBio: 20_000, creditsPerRevision: 1_000, commentBody: 50_000, displayName: 1_000, moderationNote: 10_000, commentsPerAuthorPending: 1_000, eraseBatch: 500 }
  expect(() => instance({ limits: top }, full)).not.toThrow()
  expect(() => instance({ limits: { eraseBatch: 1 } }, full)).not.toThrow()
  // The list of the SEO images keeps accepting what it accepted before.
  expect(() => instance({ seoImageTypes: [] }, full)).not.toThrow()

  for (const community of [{ enabled: true }, { credits: { enabled: true } }, { enabled: false, credits: { enabled: true } }]) expect(() => instance({ community }, store)).toThrow(CommunityStoreRequiredError)
  for (const options of [{}, { community: {} }, { community: { enabled: false } }]) expect(() => instance(options, store)).not.toThrow()
  // A mark that does not hold is no capability.
  const mark = full[COMMUNITY_STORE]
  for (const broken of [{ ...mark, version: 2 }, { ...mark, primitives: mark.primitives.slice(1) }, { ...mark, primitives: [...mark.primitives, mark.primitives[0]!] }, { ...mark, primitives: [...mark.primitives, "extra"] }, {}, null]) {
    expect(() => instance({ community: { enabled: true } }, { ...full, [COMMUNITY_STORE]: broken } as never)).toThrow(CommunityStoreRequiredError)
    expect(() => instance({}, { ...full, [COMMUNITY_STORE]: broken } as never)).not.toThrow()
  }
})

it("M16: an organization may only restrict the host; anything else is an error of its settings, without effect", async () => {
  const c = await community(w)
  const by = c.person()
  const strict = { moderation: "pre", replies: "none", rejectedParentReplies: "hidden", creditRoles: ["author", "editor"] }
  const settings: { current: unknown } = { current: null }
  const build = (community: object, limits: object = {}) => instance({ community, limits, communitySettings: { get: async () => settings.current } })
  const refused: [object, unknown, string][] = [
    [strict, { moderation: "policy" }, "moderation"], [strict, { replies: "one" }, "replies"], [strict, { rejectedParentReplies: "visibleWithoutParent" }, "rejectedParentReplies"],
    [strict, { creditRoles: ["author", "translator"] }, "creditRoles"], [strict, { creditRoles: [] }, "creditRoles"], [{}, { limits: { commentBody: 5_001 } }, "limits.commentBody"], [{}, { limits: { commentBody: 0 } }, "limits.commentBody"],
    [{}, { limits: { pageSize: 10 } }, "limits"], [{}, { enabled: false }, ""], [{}, { credits: { enabled: true } }, ""], [{}, { threadDefault: 1 }, "threadDefault"], [{}, "open", ""], [{}, [], ""],
  ]
  for (const [host, value, path] of refused) {
    settings.current = value
    w.world.telemetry.length = 0
    const error = await comment(c, by, {}, build(host)).then(() => null, error => error as { code: string; issues: { path: string }[] })
    expect(error, JSON.stringify(value)).toMatchObject({ code: "community_settings_invalid", issues: [{ path }] })
    expect(w.world.telemetry.map(event => [event.command, event.outcome])).toEqual([["createComment", "internal_error"]])
  }
  expect(await count(w, "scriptum_comments", c.org.id)).toBe(0)
  for (const value of [null, {}, { moderation: "pre" }, { creditRoles: ["editor"] }, { limits: {} }]) {
    settings.current = value
    expect((await comment(c, by, {}, build({ ...strict, replies: "one" }))).ok, JSON.stringify(value)).toBe(true)
  }
})

it("M16: each preference has its effect, a partial answer keeps the rest of the host, and an explicit discussion wins", async () => {
  const c = await community(w)
  const publisher = c.person(["comment.create", "publication.read", "comment.publish"])
  const set = (value: CommunitySettings) => { w.settings.set(c.org.id, value) }
  set({ threadDefault: "closed" })
  expect(code(await comment(c, publisher))).toBe("conflict")
  expect(await count(w, "scriptum_comment_threads", c.org.id)).toBe(0)
  unwrap(await service.setCommentThread(c.moderator(), { postId: c.postId, language: "en", status: "open", expectedStatus: "closed" }))
  const parentId = unwrap(await comment(c, publisher)).commentId
  set({ threadDefault: "open" })
  unwrap(await service.setCommentThread(c.moderator(), { postId: c.postId, language: "en", status: "closed", expectedStatus: "open" }))
  expect(code(await comment(c, publisher))).toBe("conflict")
  unwrap(await service.setCommentThread(c.moderator(), { postId: c.postId, language: "en", status: "open", expectedStatus: "closed" }))

  set({ moderation: "pre" })
  const since = w.world.policy.requests.length
  expect(unwrap(await comment(c, publisher)).state).toBe("pending")
  expect(w.world.policy.requests.slice(since).map(request => request.action)).toEqual(["comment.create", "publication.read"])
  set({ replies: "none" })
  const reply = await c.comment(publisher, { requestId: "x" })
  expect(reply.state).toBe("approved")
  expect(paths(await comment(c, publisher, { parentId }))).toEqual(["parentId"])
  set({ limits: { commentsPerAuthorPending: 1, displayName: 3 } })
  const slow = c.person()
  unwrap(await comment(c, slow))
  expect(code(await comment(c, slow))).toBe("conflict")
  expect(paths(await comment(c, c.person(), { displayName: "Long" }))).toEqual(["displayName"])
  unwrap(await comment(c, c.person(), { displayName: "Leo", body: "x".repeat(5_000) }))
  // What was written under other settings stays as it was.
  expect(await rowOf(w, parentId)).toMatchObject({ state: "approved", display_name: "Leo" })
  expect(unwrap(await service.listComments(c.person(), { postId: c.postId, language: "en" })).items).toHaveLength(2)
  // The settings of an organization are its own.
  const other = await community(w)
  unwrap(await comment(other, other.person(), { displayName: "Long enough" }))
})

it("M16: settings never stand in for the policy, and no input brings settings or an identity", async () => {
  const c = await community(w)
  w.settings.set(c.org.id, { moderation: "policy", threadDefault: "open" })
  const reader = c.person(["comment.create", "publication.read"])
  expect(unwrap(await comment(c, reader)).state).toBe("pending")
  expect(code(await comment(c, c.person([])))).toBe("access_denied")
  for (const extra of [{ moderation: "policy" }, { state: "approved" }, { authorId: "x" }, { organizationId: "x" }]) expect(code(await comment(c, reader, extra))).toBe("invalid_input")
  expect(code(await service.createContributor(reader, { name: "A", slug: "a" }))).toBe("access_denied")
})

it("M16: with the community off, only the erasures and the media question answer; the rest is unavailable before any policy or setting", async () => {
  const c = await community(w)
  const author = c.person()
  const { commentId } = await c.comment(author)
  const { contributorId } = unwrap(await service.createContributor(c.editor, { name: "Ana", slug: "ana", avatarMediaKey: await registered(c) }))
  const broken = { get: async () => { throw new Error("asked") } }
  const legacy = { transaction: createPostgresStore({ pool: w.world.db.pool() }).transaction }
  const at = { postId: c.postId, language: "en" }
  for (const [name, off] of [["off", instance({ community: { enabled: false }, communitySettings: broken })], ["legacy", instance({ communitySettings: broken }, legacy)]] as const) {
    const since = w.world.policy.requests.length
    const calls = [
      off.createContributor(c.editor, { name: "B", slug: "b" }), off.updateContributor(c.editor, { contributorId, expectedVersion: 1 }), off.localizeContributor(c.editor, { contributorId, language: "en", bio: "x" }),
      off.archiveContributor(c.editor, { contributorId }), off.listContributors(c.editor, { language: "en" }), off.getContributor(c.editor, { contributorId, language: "en" }),
      off.setCommentThread(c.moderator(), { ...at, status: "closed", expectedStatus: "open" }), off.createComment(author, { ...at, requestId: "r", body: "x", displayName: "x" }), off.withdrawComment(author, { commentId, confirm: true }),
      off.listComments(author, at), off.listMyComments(author, {}), off.reportComment(author, { commentId, reason: "spam" }), off.moderateComment(c.moderator(), { commentId, expectedState: "pending", decision: "approve" }),
      off.redactComment(c.moderator(), { commentId, reason: "spam", confirm: true }), off.listModerationQueue(c.moderator(), { language: "en" }), off.getCommentHistory(c.moderator(), { commentId }),
    ]
    for (const result of await Promise.all(calls)) expect(refusal(result), name).toMatchObject({ code: "unavailable", retryable: false })
    expect(w.world.policy.requests).toHaveLength(since)
    expect(code(await off.withdrawComment({ ...author, delegationId: "d" }, { commentId, confirm: true }))).toBe("access_denied")
    unwrap(await off.createPost(c.editor, { language: "en", ...content("Still works", `works-${randomUUID()}`) }))
  }
  const legacyOne = instance({}, legacy)
  for (const result of [await legacyOne.eraseCommenter({ organizationId: c.org.id, actorId: "x" }), await legacyOne.isMediaReferenced({ organizationId: c.org.id, key: "k" }), await legacyOne.eraseContributor(c.editor, { contributorId, confirm: true })]) {
    expect(refusal(result)).toMatchObject({ code: "unavailable", retryable: false })
  }
  const off = instance({ community: { enabled: false }, communitySettings: broken })
  const [row] = await w.world.db.fresh<{ key: string }>("SELECT avatar_media_key AS key FROM scriptum_contributors WHERE id = $1", [contributorId])
  const key = row!.key
  expect(unwrap(await off.isMediaReferenced({ organizationId: c.org.id, key }))).toEqual({ referenced: true })
  w.world.policy.grant(c.org.id, `actor:${c.editor.actor.id}`, ["media.read"], ["*"])
  expect(unwrap(await off.getMediaUsage(c.editor, { key }))).toMatchObject({ contributorsVisible: true, contributors: [{ contributorId }] })
  expect(unwrap(await legacyOne.getMediaUsage(c.editor, { key }))).toEqual({ key, revisions: [], publications: [] })
  expect(unwrap(await off.eraseCommenter({ organizationId: c.org.id, actorId: author.actor.id }))).toEqual({ comments: 1, reports: 0, remaining: 0 })
  expect(unwrap(await off.eraseContributor(c.editor, { contributorId, confirm: true }))).toEqual({ contributorId, removedMediaKey: key })
})
async function registered(c: Community, mimeType = "image/png") {
  const key = `img/${randomUUID()}`
  w.media.set(key, { mimeType, bytes: 1 })
  unwrap(await service.registerMedia(c.editor, { key }))
  return key
}

it("M16: commands that do not depend on the settings work while the port fails or answers nonsense", async () => {
  for (const value of [() => { throw new Error("down") }, { moderation: "x" } as never]) {
    const c = await community(w)
    const author = c.person()
    const { commentId } = await c.comment(author)
    const { contributorId } = unwrap(await service.createContributor(c.editor, { name: "Ana", slug: "ana" }))
    w.settings.set(c.org.id, value)
    const asked = w.asked.length
    expect(unwrap(await service.listMyComments(author, {})).items).toHaveLength(1)
    unwrap(await service.withdrawComment(author, { commentId, confirm: true }))
    unwrap(await service.eraseContributor(c.editor, { contributorId, confirm: true }))
    expect(w.asked).toHaveLength(asked)
  }
})

it.each([100, 250])("M16: the page limit is the page size of the host (%i), for the four listings", async pageSize => {
  const c = await community(w)
  const sized = instance({ limits: { pageSize, commentsPerAuthorPending: 1_000 } })
  const everything = c.person(["comment.read", "publication.read", "comment.read.own", "comment.moderate", "contributor.read"], ["en", "pt-BR", "es", "*"])
  await w.world.db.fresh(`SET session_replication_role = replica;
    INSERT INTO scriptum_comments (organization_id, id, post_id, language, author_id, request_id, request_hash, display_name, body, state, on_revision_id, first_approved_at)
      SELECT '${c.org.id}', gen_random_uuid(), '${c.postId}', 'en', '${everything.actor.id}', i::text, 'h', 'n', 'b', CASE WHEN i % 2 = 0 THEN 'pending' ELSE 'approved' END, '${c.revisions.en}',
        CASE WHEN i % 2 = 0 THEN NULL ELSE clock_timestamp() END FROM generate_series(1, ${2 * pageSize + 2}) i;
    INSERT INTO scriptum_contributors (organization_id, id, name, slug, state) SELECT '${c.org.id}', gen_random_uuid(), 'n', 's' || i, 'active' FROM generate_series(1, ${pageSize + 1}) i`)
  type Listing = (page: object) => Promise<{ ok: true; value: { items: unknown[]; cursor: string | null } } | { ok: false; error: never }>
  const listings = {
    comments: page => sized.listComments(everything, { postId: c.postId, language: "en", ...page }), queue: page => sized.listModerationQueue(everything, { language: "en", ...page }),
    mine: page => sized.listMyComments(everything, page), "mine in one language": page => sized.listMyComments(everything, { language: "en", ...page }), contributors: page => sized.listContributors(everything, { language: "en", ...page }),
  } as Record<string, Listing>
  for (const [name, list] of Object.entries(listings)) {
    for (const limit of [0, -1, 1.5, pageSize + 1]) expect(paths(await list({ limit })), `${name} ${limit}`).toEqual(["limit"])
    expect(unwrap(await list({})).items, name).toHaveLength(20)
    expect(unwrap(await list({ limit: 1 })).items, name).toHaveLength(1)
    const pages = await follow(cursor => list({ limit: pageSize, cursor }) as never)
    expect(pages[0], name).toHaveLength(pageSize)
    expect(pages.flat(), name).toHaveLength(name.startsWith("mine") ? 2 * pageSize + 2 : pageSize + 1)
  }
  const small = instance({ limits: { pageSize: 5 } })
  expect(unwrap(await small.listComments(everything, { postId: c.postId, language: "en" })).items).toHaveLength(5)
})

it("M16: an avatar follows the image types of the host, and a bio over a new limit is still read", async () => {
  const c = await community(w)
  const [png, pdf] = [await registered(c), await registered(c, "application/pdf")]
  const documents = instance({ avatarImageTypes: ["application/pdf"], limits: { contributorBio: 3 } })
  expect(paths(await documents.createContributor(c.editor, { name: "A", slug: "a", avatarMediaKey: png }))).toEqual(["avatarMediaKey"])
  unwrap(await documents.createContributor(c.editor, { name: "A", slug: "a", avatarMediaKey: pdf }))
  const { contributorId } = unwrap(await service.createContributor(c.editor, { name: "B", slug: "b", language: "en", bio: "A long bio" }))
  expect(unwrap(await documents.getContributor(c.editor, { contributorId, language: "en" })).bio).toBe("A long bio")
  expect(paths(await documents.localizeContributor(c.editor, { contributorId, language: "en", bio: "Long" }))).toEqual(["bio"])
})

it("M16: the community limits belong to the instance: no version, run or schedule takes them, and automation off changes nothing here", async () => {
  const a = await createAgentsWorld({ instances: 1 })
  try {
    const f = await fixture(a)
    const agents = a.services[0]!
    const before = await a.world.db.fresh("SELECT (SELECT count(*) FROM scriptum_agent_versions)::int AS versions, (SELECT count(*) FROM scriptum_runs)::int AS runs, (SELECT count(*) FROM scriptum_agent_schedules)::int AS schedules")
    for (const name of ["contributorName", "contributorBio", "creditsPerRevision", "commentBody", "displayName", "moderationNote", "commentsPerAuthorPending", "eraseBatch"]) {
      const limits = { [name]: 1 } as never
      const version = { agentId: f.agentId, expectedLatestNumber: 1, instructions: "", skillVersionIds: [], model: { capability: "quality" }, tools: [], autonomy: "propose" as const, outputs: ["revision" as const], limits }
      const task = { kind: "revision" as const, postId: f.postId, targetLanguage: "pt-BR" }
      for (const result of [
        await agents.createAgentVersion(f.editor, version), await agents.startRun(f.editor, { agentId: f.agentId, intentId: "x", task: { ...task, baseRevisionId: f.p1 }, limits }),
        await agents.createAgentSchedule(f.editor, { agentId: f.agentId, agentVersionId: f.agentVersionId, task, intervalMinutes: 60, limits } as never),
      ]) {
        expect(refusal(result), name).toMatchObject({ code: "invalid_input" })
        expect(paths(result).some(path => path.startsWith("limits")), `${name} ${paths(result)}`).toBe(true)
      }
    }
    expect(await a.world.db.fresh("SELECT (SELECT count(*) FROM scriptum_agent_versions)::int AS versions, (SELECT count(*) FROM scriptum_runs)::int AS runs, (SELECT count(*) FROM scriptum_agent_schedules)::int AS schedules")).toEqual(before)
  } finally { await a.close() }
  const c = await community(w)
  unwrap(await comment(c, c.person(), {}, instance({ agents: { enabled: false } })))
})
