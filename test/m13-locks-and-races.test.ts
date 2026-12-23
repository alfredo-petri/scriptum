import { randomUUID } from "node:crypto"
import { afterAll, afterEach, beforeAll, expect, it } from "vitest"
import { createScriptum, type Content, type Context, type Result, type Scriptum, type Store, type StoreTransaction } from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import { code, community, count, createCommunityWorld, eventsOf, hold, paths, refusal, rowOf, untilBlocked, type Community, type CommunityWorld, type Service } from "./support/community.ts"
import { pausingStore } from "./support/pausing-store.ts"
import { agent, blocks, content, unwrap } from "./support/world.ts"

let w: CommunityWorld
let one: Service
let two: Service
beforeAll(async () => { w = await createCommunityWorld(); [one, two] = w.services as [Service, Service] })
afterAll(async () => { expect(w.world.lockViolations).toEqual([]); await w?.close() })

afterEach(() => { w.world.before = undefined })

const contributor = async (c: Community, fields: object = {}) => unwrap(await one.createContributor(c.editor, { name: "Ana", slug: `ana-${randomUUID()}`, ...fields })).contributorId
const by = (contributorId: string) => ({ contributorId, role: "author" })
const draft = (c: Community, expectedRevisionId: string, credits?: Content["credits"]) =>
  ({ postId: c.postId, language: "en", expectedRevisionId, ...content("Next", `next-${randomUUID()}`), ...(credits ? { credits } : {}) })
const comment = (c: Community, service: Service, ctx = c.person()) => service.createComment(ctx, { postId: c.postId, language: "en", requestId: randomUUID(), body: "Hi", displayName: "Leo" })
const head = async (c: Community, language = "en") => unwrap(await one.getVariant(c.editor, { postId: c.postId, language })).revisionId

/**
 * Runs two commands in a fixed order: the first one stops before its last write, with every lock taken, until the other
 * waits for it in PostgreSQL. A deadlock would refuse one of them with a retryable `unavailable`.
 */
async function ordered(first: (service: Service) => Promise<Result<unknown>>, second: (service: Service) => Promise<Result<unknown>>, at: string[] = ["insertEvent", "insertEvents"]) {
  const holds = at.map(method => hold(w, method, 0))
  const winner = first(one)
  await Promise.race([...holds.map(({ arrived }) => arrived), winner.then(result => { throw new Error(`The first command finished before it was held: ${JSON.stringify(result)}`) })])
  const loser = second(two)
  await untilBlocked(w)
  for (const { release } of holds) release()
  const results = await Promise.all([winner, loser])
  w.world.before = undefined
  for (const result of results) if (!result.ok) expect(result.error).not.toMatchObject({ code: "unavailable" })
  return results as [Result<unknown>, Result<unknown>]
}

it("M13: the watcher reports a lock out of the global order and a write that locks after the first event", async () => {
  const calls = async (...methods: [string, ...unknown[]][]) => {
    const reports: string[] = []
    const fake = Object.fromEntries(methods.map(([name]) => [name, async () => null]))
    const store = pausingStore({ transaction: async work => work(fake as unknown as StoreTransaction) }, () => {}, method => { reports.push(method) })
    await store.transaction(async tx => { for (const [name, ...args] of methods) await (tx as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[name]!(...args) })
    return reports
  }
  const right: [string, ...unknown[]][] = [["lockCommenter", "o", "a", "shared"], ["lockPolicyVersion", "o"], ["lockPost", "o", "p", "share"], ["lockTaxonomy", "o"], ["lockContributors", "o", "shared"],
    ["getCommentThread", "o", "p", "en", "share"], ["lockPending", "o", "a"], ["getComment", "o", "c", "share"]]
  expect((await calls(...right)).filter(report => report !== "post before policy")).toEqual([])
  for (let index = 1; index < right.length; index++) {
    const swapped = [...right]
    ;[swapped[index - 1], swapped[index]] = [swapped[index]!, swapped[index - 1]!]
    expect((await calls(...swapped)).some(report => report.includes(" after ") || report.includes("before policy")), right[index]![0]).toBe(true)
  }
  expect(await calls(["insertEvents", "o", []], ["getComment", "o", "c", "update"])).toContain("getComment")
})

it("M13: advisory keys never mix organizations and actors with separators in their names", async () => {
  const pool = w.world.db.pool()
  const store = createPostgresStore({ pool })
  type Tx = StoreTransaction & { lockCommenter(o: string, a: string, m: string): Promise<void>; lockContributors(o: string, m: string): Promise<void>; lockPending(o: string, a: string): Promise<void> }
  const keys = async (work: (tx: Tx) => Promise<void>) => store.transaction(async tx => {
    await work(tx as Tx)
    return (await w.world.db.fresh<{ key: string; mode: string }>("SELECT classid || ':' || objid AS key, mode FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database()) ORDER BY 1"))
  })
  const taken = await Promise.all([
    ["a:b", "c"], ["a", "b:c"], ["a\",\"b", "c"], ["a", "b\",\"c"],
  ].flatMap(([org, actor]) => [(tx: Tx) => tx.lockCommenter(org!, actor!, "shared"), (tx: Tx) => tx.lockPending(org!, actor!)]).map(work => async () => keys(work)).reduce<Promise<{ key: string }[][]>[]>((all, next) =>
    [...all, (all.at(-1) ?? Promise.resolve([])).then(async done => [...done, await next()])], []).slice(-1))
  const found = taken[0]!.map(locks => locks.map(lock => lock.key).join())
  expect(new Set(found).size).toBe(found.length)
  expect((await keys(tx => tx.lockCommenter("o", "a", "shared"))).map(lock => lock.mode)).toEqual(["ShareLock"])
  expect((await keys(tx => tx.lockContributors("o", "exclusive"))).map(lock => lock.mode)).toEqual(["ExclusiveLock"])
})

/** Every editorial command that takes the post, ready to run after its preparation. */
const editorial: Record<string, (c: Community) => Promise<(service: Service) => Promise<Result<unknown>>>> = {
  saveDraft: async c => { const expected = await head(c); return service => service.saveDraft(c.editor, draft(c, expected)) },
  submitForReview: async c => { const { revisionId } = unwrap(await one.saveDraft(c.editor, draft(c, await head(c)))); return service => service.submitForReview(c.editor, { postId: c.postId, language: "en", revisionId }) },
  approve: async c => {
    const ref = { postId: c.postId, language: "en", revisionId: unwrap(await one.saveDraft(c.editor, draft(c, await head(c)))).revisionId }
    unwrap(await one.submitForReview(c.editor, ref))
    return service => service.approve(c.editor, ref)
  },
  publish: async c => { const ref = await approvedRevision(c); return service => service.publish(c.editor, { ...ref, expectedPublishedRevisionId: c.revisions.en }) },
  unpublish: async c => service => service.unpublish(c.editor, { postId: c.postId, language: "en", expectedPublishedRevisionId: c.revisions.en }),
  schedulePublication: async c => { const ref = await approvedRevision(c); return service => service.schedulePublication(c.editor, { ...ref, expectedPublishedRevisionId: c.revisions.en, publishAt: soon() }) },
  cancelSchedule: async c => {
    const { scheduleId } = unwrap(await one.schedulePublication(c.editor, { ...await approvedRevision(c), expectedPublishedRevisionId: c.revisions.en, publishAt: soon() }))
    return service => service.cancelSchedule(c.editor, { scheduleId })
  },
  runDuePublications: async c => {
    unwrap(await one.schedulePublication(c.editor, { ...await approvedRevision(c), expectedPublishedRevisionId: c.revisions.en, publishAt: soon() }))
    await w.world.db.fresh("UPDATE scriptum_schedules SET publish_at = now() - interval '1 minute' WHERE organization_id = $1", [c.org.id])
    return async service => { const result = await service.runDuePublications({ limit: 100 }); expect(unwrap(result).executed).toBe(1); return result }
  },
  acceptProposal: async c => { const { proposalId } = await proposal(c); return service => service.acceptProposal(c.editor, { proposalId }) },
  rejectProposal: async c => { const { proposalId } = await proposal(c); return service => service.rejectProposal(c.editor, { proposalId }) },
}
const soon = () => new Date(Date.now() + 60_000).toISOString()
async function approvedRevision(c: Community, credits?: Content["credits"]) {
  const ref = { postId: c.postId, language: "en", revisionId: unwrap(await one.saveDraft(c.editor, draft(c, await head(c), credits))).revisionId }
  unwrap(await one.submitForReview(c.editor, ref))
  unwrap(await one.approve(c.editor, ref))
  return ref
}
const translated = { inputTokens: 1, outputTokens: 1, costMicros: 1, durationMs: 1 }
/** Requested translation of the Portuguese page into English. */
const translation = async (c: Community) => unwrap(await one.requestTranslation(c.editor, {
  postId: c.postId, sourceLanguage: "pt-BR", sourceRevisionId: await head(c, "pt-BR"), targetLanguage: "en", targetBaseRevisionId: await head(c), agent,
})).operationId
/** Its pending proposal. */
const proposal = async (c: Community, credits?: Content["credits"]) =>
  unwrap(await one.completeTranslation(c.org.executor, { operationId: await translation(c), result: { ...content("Proposed", "proposed"), ...(credits ? { credits } : {}) }, usage: translated }))

it.each(Object.keys(editorial).flatMap(name => [[name, "comment"], [name, "editorial"]] as const))("M13: a comment and %s on one post wait for each other when the %s command holds the post first, and both finish", async (name, first) => {
  const c = await community(w)
  await c.approved() // the discussion exists, so only the post is disputed
  const command = await editorial[name]!(c)
  const commenting = (service: Service) => comment(c, service)
  const [a, b] = first === "comment" ? await ordered(commenting, command) : await ordered(command, commenting)
  expect(a.ok).toBe(true)
  if (name === "unpublish" && first === "editorial") expect(code(b)).toBe("not_found")
  else expect(b.ok, JSON.stringify(b)).toBe(true)
})

it("M13: two comments of different people on one post do not wait for each other", async () => {
  const c = await community(w)
  await c.approved()
  const paused = hold(w, "insertComment", 0)
  const waiting = comment(c, one)
  await paused.arrived
  // Everything the first one locked is held here, and the second still finishes, up to the counter of the events.
  expect((await comment(c, two)).ok).toBe(true)
  paused.release()
  expect((await waiting).ok).toBe(true)
})

it.each(["draft", "proposal"] as const)("M13: saveDraft and acceptProposal of one post have one order when the %s goes first: the second is refused, without a deadlock", async first => {
  const c = await community(w)
  const ana = await contributor(c)
  const expected = await head(c)
  const { proposalId } = await proposal(c, [by(ana)])
  const save = (service: Service) => service.saveDraft(c.editor, draft(c, expected, [by(ana)]))
  const accept = (service: Service) => service.acceptProposal(c.editor, { proposalId })
  const [winner, loser] = first === "draft" ? await ordered(save, accept) : await ordered(accept, save)
  expect(winner.ok).toBe(true)
  expect(code(loser)).toBe(first === "draft" ? "stale" : "conflict")
  expect(await w.world.db.fresh("SELECT count(*)::int AS n FROM scriptum_revision_credits WHERE organization_id = $1", [c.org.id])).toEqual([{ n: 1 }])
})

/** Writes that give credits: how to prepare each one, where a refused credit is reported and how many rows it leaves. */
const writes: Record<string, (c: Community, credits: Content["credits"]) => Promise<(service: Service) => Promise<Result<unknown>>>> = {
  saveDraft: async (c: Community, credits: Content["credits"]) => { const expected = await head(c); return (service: Service) => service.saveDraft(c.editor, draft(c, expected, credits)) },
  createPost: async (c: Community, credits: Content["credits"]) => (service: Service) => service.createPost(c.editor, { language: "en", ...content("New", `new-${randomUUID()}`), credits: credits! }),
  acceptProposal: async (c: Community, credits: Content["credits"]) => { const { proposalId } = await proposal(c, credits); return (service: Service) => service.acceptProposal(c.editor, { proposalId }) },
  restoreRevision: async (c, credits) => {
    const { revisionId } = unwrap(await one.saveDraft(c.editor, draft(c, await head(c), credits)))
    const { revisionId: expectedRevisionId } = unwrap(await one.saveDraft(c.editor, draft(c, revisionId)))
    return service => service.restoreRevision(c.editor, { postId: c.postId, language: "en", revisionId, expectedRevisionId })
  },
  acknowledgeSource: async (c, credits) => {
    const { proposalId } = await proposal(c, credits)
    const { revisionId: expectedRevisionId } = unwrap(await one.acceptProposal(c.editor, { proposalId }))
    const { revisionId: sourceRevisionId } = unwrap(await one.saveDraft(c.editor, { postId: c.postId, language: "pt-BR", expectedRevisionId: await head(c, "pt-BR"), ...content("Outra", `outra-${randomUUID()}`) }))
    return service => service.acknowledgeSource(c.editor, { postId: c.postId, language: "en", expectedRevisionId, sourceRevisionId })
  },
  completeTranslation: async (c, credits) => {
    const operationId = await translation(c)
    return service => service.completeTranslation(c.org.executor, { operationId, result: { ...content("Proposed", "proposed"), credits: credits! }, usage: translated })
  },
}
it.each(Object.keys(writes).flatMap(name => (["archive", "erase"] as const).map(change => [name, change] as const)))("M13: %s with a credit crosses the %s of the contributor in both orders, never with a partial write", async (name, change) => {
  for (const first of ["write", "change"] as const) {
    const c = await community(w)
    const ana = await contributor(c)
    const write = await writes[name]!(c, [by(ana)])
    // A translation leaves a proposal, with its credits inside; the others leave a revision and its credits.
    const tables = name === "completeTranslation" ? ["scriptum_proposals"] : ["scriptum_revision_credits", "scriptum_revisions"]
    const totals = () => Promise.all(tables.map(table => count(w, table, c.org.id)))
    const before = await totals()
    const alter = (service: Service): Promise<Result<unknown>> => change === "archive" ? service.archiveContributor(c.editor, { contributorId: ana }) : service.eraseContributor(c.editor, { contributorId: ana, confirm: true })
    const [winner, loser] = first === "write" ? await ordered(write, alter) : await ordered(alter, write)
    expect(winner.ok).toBe(true)
    if (first === "write") expect(loser.ok).toBe(true)
    else expect(paths(loser)).toEqual([name === "completeTranslation" ? "result.credits.0.contributorId" : "credits.0.contributorId"])
    expect(await totals()).toEqual(before.map(total => total + (first === "write" ? 1 : 0)))
  }
})

it("M13: the erasure of a commenter crosses every command on contributors, and a publication with credits, in both orders", async () => {
  const commands: Record<string, (c: Community, contributorId: string) => Promise<(service: Service) => Promise<Result<unknown>>>> = {
    updateContributor: async (c, contributorId) => service => service.updateContributor(c.editor, { contributorId, expectedVersion: 1, name: "New" }),
    localizeContributor: async (c, contributorId) => service => service.localizeContributor(c.editor, { contributorId, language: "en", bio: "Hi" }),
    archiveContributor: async (c, contributorId) => service => service.archiveContributor(c.editor, { contributorId }),
    eraseContributor: async (c, contributorId) => service => service.eraseContributor(c.editor, { contributorId, confirm: true }),
    publish: async (c, contributorId) => { const ref = await approvedRevision(c, [by(contributorId)]); return service => service.publish(c.editor, { ...ref, expectedPublishedRevisionId: c.revisions.en }) },
    runDuePublications: async (c, contributorId) => {
      unwrap(await one.schedulePublication(c.editor, { ...await approvedRevision(c, [by(contributorId)]), expectedPublishedRevisionId: c.revisions.en, publishAt: soon() }))
      await w.world.db.fresh("UPDATE scriptum_schedules SET publish_at = now() - interval '1 minute' WHERE organization_id = $1", [c.org.id])
      return service => service.runDuePublications({ limit: 100 })
    },
  }
  for (const [name, prepare] of Object.entries(commands)) for (const first of ["command", "erasure"] as const) {
    const c = await community(w)
    const contributorId = await contributor(c, { actorId: "leo" })
    const command = await prepare(c, contributorId)
    const erase = (service: Service) => service.eraseCommenter({ organizationId: c.org.id, actorId: "leo" })
    const [winner, loser] = first === "command" ? await ordered(command, erase) : await ordered(erase, command)
    const label = `${name}, ${first} first`
    expect(winner.ok, label).toBe(true)
    // A form read before the link was removed is stale; the other commands do not name a version.
    if (name === "updateContributor" && first === "erasure") expect(code(loser), label).toBe("conflict")
    else expect(loser.ok, label).toBe(true)
    expect(unwrap(await erase(one)), label).toEqual({ comments: 0, reports: 0, remaining: 0 })
    // The unlinking itself is never announced: it would name the contributor next to the anonymous comments.
    expect((await eventsOf(w, c.org.id, "contributor.updated")).length, label).toBe(name === "updateContributor" && first === "command" ? 1 : 0)
    expect(await w.world.db.fresh("SELECT actor_id FROM scriptum_contributors WHERE id = $1", [contributorId]), label).toEqual([{ actor_id: null }])
  }
}, 60_000)

it("M13: a draft with terms and credits crosses moveTerm without a deadlock", async () => {
  for (const first of ["draft", "move"] as const) {
    const c = await community(w)
    w.world.policy.grant(c.org.id, `actor:${c.editor.actor.id}`, ["taxonomy.manage", "taxonomy.read"], ["en", "*"])
    const term = async (slug: string) => unwrap(await one.createTerm(c.editor, { language: "en", kind: "category", name: slug, slug, parentId: null })).termId
    const [a, b] = [await term("a"), await term("b")]
    const expected = await head(c)
    const ana = await contributor(c)
    const save = (service: Service) => service.saveDraft(c.editor, { ...draft(c, expected, [by(ana)]), terms: { categories: [a], tags: [] } })
    const move = (service: Service) => service.moveTerm(c.editor, { termId: a, parentId: b })
    const [winner, loser] = first === "draft" ? await ordered(save, move) : await ordered(move, save)
    expect([winner.ok, loser.ok], JSON.stringify([winner, loser])).toEqual([true, true])
  }
})

it("M13: a withdrawal of the publication and a new policy version finish while comments never stop, and nothing is written after them", async () => {
  const c = await community(w)
  const results: Result<unknown>[] = []
  const created = Promise.withResolvers<void>()
  let answered = false
  const deadline = Date.now() + 20_000
  // Eight people comment one after the other until the withdrawal answers, and then once more.
  const people = Array.from({ length: 8 }, async (_, index) => {
    const reader = c.person(undefined, ["en"])
    const send = async () => { const result = await comment(c, index % 2 ? one : two, reader); results.push(result); if (result.ok) created.resolve(); return result }
    let sent = 0
    for (; !answered && sent < 19 && Date.now() < deadline; sent++) await send()
    // Whoever filled the ceiling of pending comments goes on as somebody else.
    while (!answered && Date.now() < deadline) { const result = await comment(c, index % 2 ? one : two); results.push(result) }
    return send()
  })
  await created.promise
  const moved = two.advancePolicyVersion(c.org.id)
  const unpublished = one.unpublish(c.editor, { postId: c.postId, language: "en", expectedPublishedRevisionId: c.revisions.en })
  await moved
  const outcome = await unpublished
  answered = true
  expect(Date.now()).toBeLessThan(deadline)
  expect(outcome.ok).toBe(true)
  for (const last of await Promise.all(people)) expect(code(last)).toBe("not_found")

  const written = results.filter(result => result.ok).length
  expect(written).toBeGreaterThan(0)
  for (const result of results) if (!result.ok) expect(["not_found", "unavailable"]).toContain(result.error.code)
  expect(await count(w, "scriptum_comments", c.org.id)).toBe(written)
  const types = (await w.world.db.fresh<{ type: string }>("SELECT type FROM scriptum_events WHERE organization_id = $1 ORDER BY position", [c.org.id])).map(row => row.type)
  expect(types.indexOf("comment.created")).toBeLessThan(types.indexOf("publication.unpublished"))
  expect(types.lastIndexOf("comment.created")).toBeLessThan(types.indexOf("publication.unpublished"))
}, 60_000)

it.each(["moderation", "redaction"] as const)("M13: the erasure of a commenter and a %s of the same comment have one order, and no note survives", async kind => {
  for (const first of [kind, "erasure"] as const) {
    const c = await community(w)
    const [author, moderator] = [c.person(), c.moderator()]
    const { commentId } = await c.comment(author)
    unwrap(await one.moderateComment(moderator, { commentId, expectedState: "pending", decision: "approve", note: "PRIVATE-1" }))
    const decide = (service: Service): Promise<Result<unknown>> => kind === "moderation"
      ? service.moderateComment(moderator, { commentId, expectedState: "approved", decision: "reject", reason: "abuse", note: "PRIVATE-2" })
      : service.redactComment(moderator, { commentId, reason: "personal_data", confirm: true })
    const erase = (service: Service) => service.eraseCommenter({ organizationId: c.org.id, actorId: author.actor.id })
    const [winner, loser] = first === "erasure" ? await ordered(erase, decide) : await ordered(decide, erase)
    expect(winner.ok).toBe(true)
    if (first === "erasure") expect(code(loser)).toBe("conflict")
    else expect(loser).toEqual({ ok: true, value: { comments: 1, reports: 0, remaining: 0 } })
    const row = await rowOf(w, commentId)
    expect(row).toMatchObject({ author_id: null, request_id: null, body: null, display_name: null, request_hash: null, author_erased_at: expect.any(Date) })
    // A redaction that came first stays one; a decision that lost the race left no trace.
    expect([row.removal, row.state]).toEqual([kind === "redaction" && first !== "erasure" ? "redacted" : "erased", kind === "moderation" && first !== "erasure" ? "rejected" : "approved"])
    const decisions = await w.world.db.fresh<{ note: string | null }>("SELECT note FROM scriptum_comment_decisions WHERE comment_id = $1", [commentId])
    expect(decisions).toEqual(Array(first === "erasure" ? 1 : 2).fill({ note: null }))
    expect(await eventsOf(w, c.org.id, "comment.removed")).toHaveLength(1)
  }
})

it("M13: one request keeps its answer in one organization and says nothing to the others", async () => {
  const c = await community(w)
  const other = await community(w)
  const leo = c.person()
  const sent = { postId: c.postId, language: "en", requestId: "same", body: "  Cafe\u0301 ", displayName: " Leo " }
  const first = unwrap(await one.createComment(leo, sent))
  expect(unwrap(await two.createComment(leo, { ...sent, body: "Café", displayName: "Leo", requestId: " same " }))).toEqual({ ...first, created: false })
  expect(await rowOf(w, first.commentId)).toMatchObject({ body: "Café", display_name: "Leo", request_id: "same" })
  const elsewhere = other.person(undefined, undefined, leo.actor.id)
  expect(unwrap(await one.createComment(elsewhere, { ...sent, postId: other.postId })).commentId).not.toBe(first.commentId)
  expect(unwrap(await one.createComment(c.person(), sent)).created).toBe(true)
})

it.each([["lock_timeout", "55P03"], ["statement_timeout", "57014"]])("M14: %s (%s) is a retryable refusal in the commands that already existed and in the new ones", async setting => {
  const c = await community(w)
  const expected = await head(c)
  const pool = w.world.db.pool()
  pool.options.options = `-c ${setting}=150`
  const impatient = createScriptum({ store: createPostgresStore({ pool }), policy: w.world.policy, blocks, languages: ["en", "pt-BR", "es"], telemetry: { record: event => { w.world.telemetry.push(event) } } }) as Service
  const blocker = await w.world.db.pool().connect()
  try {
    await blocker.query("BEGIN")
    await blocker.query("SELECT 1 FROM scriptum_posts WHERE organization_id = $1 AND id = $2 FOR UPDATE", [c.org.id, c.postId])
    w.world.telemetry.length = 0
    const refused = [
      await impatient.saveDraft(c.editor, draft(c, expected)), await impatient.unpublish(c.editor, { postId: c.postId, language: "en", expectedPublishedRevisionId: c.revisions.en }), await comment(c, impatient),
    ]
    for (const result of refused) expect(refusal(result)).toMatchObject({ code: "unavailable", retryable: true })
    expect(w.world.telemetry.map(event => event.outcome)).toEqual(["unavailable", "unavailable", "unavailable"])
  } finally {
    await blocker.query("ROLLBACK")
    blocker.release()
  }
  expect((await impatient.saveDraft(c.editor, draft(c, expected))).ok).toBe(true)
})

it("M14: a policy of 0.4 that throws on an action it does not know still lets media usage answer", async () => {
  const c = await community(w)
  const key = `img/${randomUUID()}`
  w.media.set(key, { mimeType: "image/png", bytes: 1 })
  unwrap(await one.registerMedia(c.editor, { key }))
  await contributor(c, { avatarMediaKey: key })
  const known = new Set(["media.read", "revision.read", "publication.read"])
  const old = createScriptum({
    store: createPostgresStore({ pool: w.world.db.pool() }), blocks, languages: ["en"],
    policy: { authorize: request => { if (!known.has(request.action)) throw new Error(`Unknown action ${request.action}`); return true } },
  })
  expect(unwrap(await old.getMediaUsage(c.editor, { key }))).toEqual({ key, revisions: [], publications: [], contributors: [], contributorsVisible: false })
})

it("M13: a policy version that moves once asks again, and three times refuses without effect, in the commands that write", async () => {
  type Command = (c: Community, ctx: Context) => Promise<Result<unknown>>
  const commands: Record<string, { by(c: Community): Context; run: Command }> = {
    setCommentThread: { by: c => c.moderator(), run: (c, ctx) => one.setCommentThread(ctx, { postId: c.postId, language: "en", status: "closed", expectedStatus: "open" }) },
    createContributor: { by: c => c.editor, run: (_, ctx) => one.createContributor(ctx, { name: "A", slug: "a" }) },
    saveDraft: { by: c => c.editor, run: async (c, ctx) => one.saveDraft(ctx, draft(c, c.revisions.en)) },
    listComments: { by: c => c.person(), run: (c, ctx) => one.listComments(ctx, { postId: c.postId, language: "en" }) },
    listContributors: { by: c => c.editor, run: (_, ctx) => one.listContributors(ctx, { language: "en", scope: "public" }) },
    getContributor: { by: c => c.editor, run: (_, ctx) => one.getContributor(ctx, { language: "en", slug: "nobody" }) },
  }
  for (const [name, { by: who, run }] of Object.entries(commands)) for (const moves of [1, 3]) {
    const c = await community(w)
    const ctx = who(c)
    const before = (await eventsOf(w, c.org.id)).length
    let moved = 0
    w.world.before = async (method, _, args) => { if (method === "lockPolicyVersion" && args[0] === c.org.id && moved < moves) { moved += 1; await two.advancePolicyVersion(c.org.id) } }
    w.world.telemetry.length = 0
    const result = await run(c, ctx)
    w.world.before = undefined
    expect(w.world.telemetry.at(-1), name).toMatchObject({ command: name, policyAttempts: moves === 1 ? 2 : 3 })
    if (moves === 3) {
      expect(refusal(result), name).toMatchObject({ code: "unavailable", retryable: true })
      expect(await eventsOf(w, c.org.id)).toHaveLength(before)
    } else if (name === "getContributor") expect(code(result)).toBe("not_found")
    else expect(result.ok, name).toBe(true)
  }
})

it("M14: a store, a service and views written for 0.4 compile and run without the new optional fields", async () => {
  const legacy: Store = { transaction: createPostgresStore({ pool: w.world.db.pool() }).transaction }
  const service: Scriptum = createScriptum({ store: legacy, policy: w.world.policy, blocks, languages: ["en"] })
  const c = await community(w)
  const usage: import("../src/index.ts").MediaUsage = { key: "k", revisions: [], publications: [] }
  void usage
  const { postId, revisionId } = unwrap(await service.createPost(c.editor, { language: "en", ...content("Old", "old") }))
  const ref = { postId, language: "en", revisionId }
  unwrap(await service.submitForReview(c.editor, ref))
  unwrap(await service.approve(c.editor, ref))
  unwrap(await service.publish(c.editor, { ...ref, expectedPublishedRevisionId: null }))
  expect(unwrap(await service.getPublished(c.editor, { postId, language: "en" }))).not.toHaveProperty("credits")
  expect(unwrap(await one.getPublished(c.editor, { postId, language: "en" })).credits).toEqual([])
})
