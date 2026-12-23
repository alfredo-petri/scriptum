import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import type { Context, Result } from "../src/index.ts"
import { code, community, createCommunityWorld, eventsOf, follow, forged, hold, opened, paths, readerActions, refusal, type Community, type CommunityWorld, type Service } from "./support/community.ts"
import { unwrap } from "./support/world.ts"

let w: CommunityWorld
let one: Service
let two: Service
beforeAll(async () => {
  w = await createCommunityWorld({ extra: { community: { credits: { enabled: true }, rejectedParentReplies: "visibleWithoutParent" } } })
  ;[one, two] = w.services as [Service, Service]
})
afterAll(async () => { expect(w.world.lockViolations).toEqual([]); await w?.close() })

const reject = async (c: Community, commentId: string) => unwrap(await one.moderateComment(c.moderator(), { commentId, expectedState: "approved", decision: "reject", reason: "abuse" }))
const approve = async (c: Community, commentId: string, expectedState: "pending" | "rejected" = "rejected") => unwrap(await one.moderateComment(c.moderator(), { commentId, expectedState, decision: "approve" }))
const listing = (c: Community, by: Context, fields = {}) => (cursor: string | null) => one.listComments(by, { postId: c.postId, language: "en", cursor, ...fields })
const ids = (pages: { commentId: string }[][]) => pages.flat().map(item => item.commentId)

it("M06: visible comments keep the place of their first approval; items and markers have exact keys", async () => {
  const c = await community(w)
  w.settings.set(c.org.id, { rejectedParentReplies: "hidden" })
  const author = c.person([...readerActions, "comment.publish"])
  const [a, b, d] = [await c.approved(author), await c.approved(), await c.approved()]
  const reply = await c.approved(undefined, { parentId: a })
  const read = async (by = author) => (await follow(listing(c, by, { limit: 2 }))).flat()
  expect(ids([await read()])).toEqual([a, b, d, reply])
  await reject(c, b)
  expect(ids([await read()])).toEqual([a, d, reply])
  await approve(c, b)
  const items = await read()
  expect(ids([items])).toEqual([a, b, d, reply])
  expect(Object.keys(items[0]!).sort()).toEqual(["approvedAt", "body", "commentId", "createdAt", "displayName", "mine", "onRevisionId", "parentId"])
  expect(items.map(item => item.mine)).toEqual([true, false, false, false])
  unwrap(await one.withdrawComment(author, { commentId: a, confirm: true }))
  unwrap(await one.redactComment(c.moderator(), { commentId: d, reason: "spam", confirm: true }))
  const [marker, ...rest] = await read()
  expect(marker).toEqual({ commentId: a, parentId: null, createdAt: expect.any(Date), onRevisionId: c.revisions.en, mine: true, removed: true })
  // A removed comment without a visible reply leaves nothing.
  expect(ids([rest])).toEqual([b, reply])
  expect(JSON.stringify([marker, rest])).not.toContain(author.actor.id)

  unwrap(await one.unpublish(c.editor, { postId: c.postId, language: "en", expectedPublishedRevisionId: c.revisions.en }))
  expect(code(await listing(c, author)(null))).toBe("not_found")
})

it("M06: a republished post shows its discussion again", async () => {
  const c = await community(w)
  const id = await c.approved()
  unwrap(await one.unpublish(c.editor, { postId: c.postId, language: "en", expectedPublishedRevisionId: c.revisions.en }))
  const { content } = await import("./support/world.ts")
  const { publishRevision } = await import("./support/community.ts")
  const { revisionId } = unwrap(await one.saveDraft(c.editor, { postId: c.postId, language: "en", expectedRevisionId: c.revisions.en, ...content("Again", `again-${randomUUID()}`) }))
  await publishRevision(one, c.editor, { postId: c.postId, language: "en", revisionId })
  expect(ids([unwrap(await listing(c, c.person())(null)).items])).toEqual([id])
})

it.each(["hidden", "visibleWithoutParent"] as const)("M06: replies of a rejected parent follow `%s`, also after the parent is removed, without changing", async mode => {
  const c = await community(w)
  w.settings.set(c.org.id, { rejectedParentReplies: mode })
  const owner = c.person([...readerActions, "comment.publish"])
  const parent = await c.approved(owner)
  const reply = await c.approved(undefined, { parentId: parent })
  const read = async () => unwrap(await listing(c, c.person())(null)).items
  const expected = mode === "hidden" ? [] : [{ commentId: reply, parentId: null }]
  await reject(c, parent)
  expect(await read()).toMatchObject(expected)
  expect(await read()).toHaveLength(expected.length)
  const answer = await one.createComment(c.person(), { postId: c.postId, language: "en", requestId: "x", parentId: reply, body: "No", displayName: "N" })
  expect(code(answer)).toBe("conflict")
  await approve(c, parent)
  expect(await read()).toMatchObject([{ commentId: parent }, { commentId: reply, parentId: parent }])
  await reject(c, parent)
  unwrap(await one.withdrawComment(owner, { commentId: parent, confirm: true }))
  const after = await read()
  expect(after).toHaveLength(expected.length)
  expect(JSON.stringify(after)).not.toContain(parent)
  // The report follows what a reader sees.
  expect((await one.reportComment(c.person(), { commentId: reply, reason: "spam" })).ok).toBe(mode === "visibleWithoutParent")
})

it("M06: a page of hidden replies is never empty nor changes the cursors of the visible ones", async () => {
  const build = async (withHidden: boolean) => {
    const c = await community(w)
    w.settings.set(c.org.id, { rejectedParentReplies: "hidden" })
    const visible: string[] = []
    const hidden = async () => {
      if (!withHidden) return
      const parent = await c.approved()
      for (let n = 0; n < 5; n++) await c.approved(undefined, { parentId: parent })
      await reject(c, parent)
    }
    await hidden()
    for (let n = 0; n < 2; n++) visible.push(await c.approved())
    await hidden()
    for (let n = 0; n < 3; n++) visible.push(await c.approved())
    await hidden()
    return { c, visible }
  }
  const sizes = []
  for (const withHidden of [true, false]) {
    const { c, visible } = await build(withHidden)
    const pages = await follow(listing(c, c.person(), { limit: 2 }))
    expect(ids(pages)).toEqual(visible)
    sizes.push(pages.map(page => page.length))
    if (withHidden) {
      w.settings.set(c.org.id, {})
      expect(ids(await follow(listing(c, c.person(), { limit: 2 })))).toHaveLength(visible.length + 15)
    }
  }
  expect(sizes).toEqual([[2, 2, 1], [2, 2, 1]])
})

it("M06: a cursor is bound to its listing; it is readable, holds no personal data, and a forged one is refused or harmless", async () => {
  const c = await community(w)
  const [reader, moderator] = [c.person(), c.moderator()]
  const other = await c.publish()
  for (let n = 0; n < 2; n++) { await c.approved(undefined, { body: "PRIVATE", displayName: "PRIVATE" }); await c.comment(reader, { body: "PRIVATE" }) }
  const { cursor } = unwrap(await listing(c, reader, { limit: 1 })(null))
  const queue = unwrap(await one.listModerationQueue(moderator, { language: "en", postId: c.postId, limit: 1 })).cursor
  const mine = unwrap(await one.listMyComments(reader, { limit: 1 })).cursor
  for (const text of [cursor!, queue!, mine!]) {
    expect(JSON.stringify(opened(text))).not.toMatch(new RegExp(`PRIVATE|${reader.actor.id}|${c.org.id}`))
    expect(Object.keys(opened(text)).sort()).toEqual(["i", "k", "s", "t", "v"])
  }
  const elsewhere = await community(w)
  const refused = [
    one.listComments(reader, { postId: other.postId, language: "en", cursor }), one.listComments(reader, { postId: c.postId, language: "pt-BR", cursor }),
    one.listComments(elsewhere.person(), { postId: elsewhere.postId, language: "en", cursor }), one.listComments(reader, { postId: c.postId, language: "en", cursor: queue }),
    one.listModerationQueue(moderator, { language: "en", limit: 1, cursor: queue }), one.listModerationQueue(moderator, { language: "en", postId: other.postId, cursor: queue }),
    one.listModerationQueue(moderator, { language: "en", postId: c.postId, state: "approved", cursor: queue }), one.listModerationQueue(moderator, { language: "en", postId: c.postId, reported: false, cursor: queue }),
    one.listMyComments(c.person(), { cursor: mine }), one.listComments(reader, { postId: c.postId, language: "en", cursor: "c1.e30" }), one.listComments(reader, { postId: c.postId, language: "en", cursor: "nope" }),
    ...[{ t: "2026-13-01T00:00:00.000000Z" }, { t: "now" }, { i: "1; DROP TABLE" }, { v: 2 }, { s: "0" }, { p: randomUUID() }].map(change => one.listComments(reader, { postId: c.postId, language: "en", cursor: forged({ ...opened(cursor!), ...change }) })),
  ]
  for (const [index, result] of (await Promise.all(refused)).entries()) expect(code(result), String(index)).toBe("invalid_input")
  // A position that somebody made up only moves inside what the caller may read anyway.
  const moved = await one.listComments(reader, { postId: c.postId, language: "en", cursor: forged({ ...opened(cursor!), i: randomUUID(), t: "2000-01-01T00:00:00.000000Z" }) })
  expect(unwrap(moved).items).toHaveLength(2)
})

it("M06: what stays visible during the paging appears once while an approval crosses it, and the event tells about the rest", async () => {
  const c = await community(w)
  const early = await c.comment(c.person())
  const visible = [await c.approved(), await c.approved()]
  // The approval has its place, but commits after the reader went past it.
  const paused = hold(w, "insertCommentDecision", 1)
  const approving = two.moderateComment(c.moderator(), { commentId: early.commentId, expectedState: "pending", decision: "approve" })
  await paused.arrived
  visible.push(await c.approved())
  const first = unwrap(await listing(c, c.person(), { limit: 3 })(null))
  paused.release()
  unwrap(await approving)
  const seen = [...ids([first.items]), ...(first.cursor ? ids(await follow(cursor => listing(c, c.person(), { limit: 3 })(cursor ?? first.cursor))) : [])]
  expect(visible.every(id => seen.filter(other => other === id).length === 1)).toBe(true)
  expect(new Set(seen).size).toBe(seen.length)
  expect((await eventsOf(w, c.org.id, "comment.moderated")).map(event => event.data.commentId)).toContain(early.commentId)
})

it("M06: every instant comes from the database, whatever clock the instances have", async () => {
  const skewed = await createCommunityWorld({ instances: 1, extra: { clock: { now: () => new Date(Date.now() - 3_600_000) } } })
  try {
    const c = await community(skewed)
    const created = []
    for (let n = 0; n < 4; n++) created.push(await c.approved())
    const [row] = await skewed.world.db.fresh<{ close: boolean }>("SELECT bool_and(abs(extract(epoch FROM clock_timestamp() - created_at)) < 60 AND first_approved_at = created_at) AS close FROM scriptum_comments")
    expect(row).toEqual({ close: true })
    expect(ids(await follow(cursor => skewed.services[0]!.listComments(c.person(), { postId: c.postId, language: "en", limit: 1, cursor })))).toEqual(created)
  } finally { await skewed.close() }
})

/** Queue of `n` pending comments in as many posts, or in one, and a last one in the post of the community. */
async function queue(n: number, onePost: boolean) {
  const c = await community(w)
  const reader = c.person()
  await w.world.db.fresh(`SET session_replication_role = replica;
    INSERT INTO scriptum_comments (organization_id, id, post_id, language, author_id, request_id, request_hash, display_name, body, state, on_revision_id)
    SELECT '${c.org.id}', gen_random_uuid(), ${onePost ? `'${randomUUID()}'` : "gen_random_uuid()"}, 'en', 'u', i::text, 'h', 'n', 'b', 'pending', gen_random_uuid() FROM generate_series(1, ${n}) i`)
  const { commentId } = await c.comment(reader)
  return { c, commentId }
}
/** Requests to the policy, reads of the queue and rows read by one call. */
async function measured<T>(work: () => Promise<T>) {
  const since = w.world.policy.requests.length
  let reads = 0
  w.world.before = (method, _, args) => { if (method === "listModerationQueue") { reads += 1; expect((args[1] as { limit: number }).limit).toBeLessThanOrEqual(101) } }
  try { return { result: await work(), requests: w.world.policy.requests.slice(since), reads } } finally { w.world.before = undefined }
}

it.each([[false, "one post each"], [true, "a single post"]])("M06: the queue costs one read and a bounded number of decisions, and refuses without reading (1,001 before mine, %s: %s)", async onePost => {
  const { c, commentId } = await queue(1_001, onePost)
  const [nobody, everything] = [c.person(), c.moderator()]
  const denials = new Set<string>()
  for (const by of [nobody, nobody]) {
    const { result, requests, reads } = await measured(() => one.listModerationQueue(by, { language: "en" }))
    denials.add(JSON.stringify(refusal(result)))
    expect([requests.length, reads]).toEqual([1, 0])
    expect(requests[0]).not.toHaveProperty("postId")
  }
  const empty = await community(w)
  denials.add(JSON.stringify(refusal(await one.listModerationQueue(empty.person(), { language: "en" }))))

  // A moderator of one post is refused on the wide queue and finds the item at once with the post.
  const single = c.person([])
  w.world.policy.grantPost(c.org.id, `actor:${single.actor.id}`, "comment.moderate", "en", c.postId)
  denials.add(JSON.stringify(refusal(await one.listModerationQueue(single, { language: "en" }))))
  for (const postId of [randomUUID(), (await c.publish()).postId]) {
    const { result, reads } = await measured(() => one.listModerationQueue(single, { language: "en", postId }))
    denials.add(JSON.stringify(refusal(result)))
    expect(reads).toBe(0)
  }
  expect([...denials]).toEqual([JSON.stringify({ code: "access_denied", message: "Access denied", retryable: false })])
  const mine = await measured(() => one.listModerationQueue(single, { language: "en", postId: c.postId, limit: 1 }))
  expect(unwrap(mine.result)).toMatchObject({ items: [{ commentId }], cursor: null })
  expect([mine.requests.length, mine.reads]).toEqual([1, 1])

  const page = await measured(() => one.listModerationQueue(everything, { language: "en", limit: 100 }))
  expect(page.reads).toBe(1)
  expect(page.requests.length).toBeLessThanOrEqual(102)
  expect(new Set(page.requests.map(request => request.postId ?? "*")).size).toBe(page.requests.length)
  const pages = await follow(cursor => one.listModerationQueue(everything, { language: "en", limit: 100, cursor }))
  expect(pages.map(items => items.length)).toEqual([...Array(10).fill(100), 2])
  expect(new Set(ids(pages)).size).toBe(1_002)
}, 60_000)

it("M06: a policy that grants the language and refuses one post fails closed on the pages that touch it, extra row included", async () => {
  const c = await community(w)
  const other = await c.publish()
  const reader = c.person()
  for (let n = 0; n < 2; n++) await c.comment(reader)
  await c.comment(reader, { postId: other.postId })
  const moderator = c.moderator()
  w.world.policy.denyPost(c.org.id, `actor:${moderator.actor.id}`, "comment.moderate", other.postId)
  const plain = refusal(await one.listModerationQueue(c.person(), { language: "en" }))
  expect(unwrap(await one.listModerationQueue(moderator, { language: "en", limit: 1 })).items).toHaveLength(1)
  for (const limit of [2, 3]) expect(refusal(await one.listModerationQueue(moderator, { language: "en", limit }))).toEqual(plain)
  expect(unwrap(await one.listModerationQueue(moderator, { language: "en", postId: c.postId })).items).toHaveLength(2)
})

it("M06: the filters of the queue combine, removed comments never enter it, and items never name who reported", async () => {
  const c = await community(w)
  const author = c.person([...readerActions, "comment.publish"])
  const moderator = c.moderator()
  const [reported, plain, withdrawn, redacted] = [await c.approved(), await c.approved(), await c.approved(author), await c.approved()]
  const reporters = [c.person(), c.person(), c.person()]
  for (const [index, reason] of (["spam", "personal_data", "spam"] as const).entries()) for (const commentId of [reported, withdrawn, redacted]) unwrap(await one.reportComment(reporters[index]!, { commentId, reason }))
  unwrap(await one.withdrawComment(author, { commentId: withdrawn, confirm: true }))
  unwrap(await one.redactComment(moderator, { commentId: redacted, reason: "spam", confirm: true }))
  const pending = (await c.comment(c.person())).commentId
  const read = async (filters: object) => unwrap(await one.listModerationQueue(moderator, { language: "en", ...filters })).items
  expect(ids([await read({})])).toEqual([pending])
  expect(ids([await read({ reported: true })])).toEqual([])
  expect(ids([await read({ reported: false })])).toEqual([pending])
  expect(ids([await read({ state: "approved" })])).toEqual([reported, plain])
  expect(ids([await read({ state: "approved", reported: false })])).toEqual([plain])
  const [item] = await read({ state: "approved", reported: true })
  expect(item).toMatchObject({ commentId: reported, reportCount: 3, reportReasons: ["spam", "personal_data"] })
  expect(Object.keys(item!).sort()).toEqual(["approvedAt", "body", "commentId", "createdAt", "displayName", "language", "onRevisionId", "parentId", "postId", "reportCount", "reportReasons", "state"])
  for (const { actor } of reporters) expect(JSON.stringify(item)).not.toContain(actor.id)
})

it("M06: a policy version that moves during the read of the queue asks again up to three times", async () => {
  const { c } = await queue(1, false)
  const moderator = c.moderator()
  for (const moves of [1, 3]) {
    let moved = 0
    w.world.before = async (method, _, args) => { if (method === "lockPolicyVersion" && args[0] === c.org.id && moved < moves) { moved += 1; await two.advancePolicyVersion(c.org.id) } }
    const result = await one.listModerationQueue(moderator, { language: "en" })
    w.world.before = undefined
    if (moves === 1) expect(unwrap(result).items).toHaveLength(2)
    else expect(refusal(result)).toMatchObject({ code: "unavailable", retryable: true })
  }
})

it("M06: a cursor with a day that does not exist is refused in every listing, never sent to the database", async () => {
  const c = await community(w)
  const everything = c.person([...readerActions, "comment.moderate", "contributor.read", "publication.read"], ["en", "*"])
  const people: string[] = []
  for (let n = 0; n < 2; n++) {
    await c.comment(everything)
    await c.approved()
    people.push(unwrap(await one.createContributor(c.editor, { name: "N", slug: `n-${n}` })).contributorId)
  }
  for (let n = 0; n < 2; n++) await c.publish({ credits: [{ contributorId: people[0]!, role: "author" }] })
  const listings: Record<string, (cursor?: string) => Promise<Result<{ cursor: string | null }>>> = {
    comments: cursor => one.listComments(everything, { postId: c.postId, language: "en", limit: 1, ...(cursor ? { cursor } : {}) }),
    queue: cursor => one.listModerationQueue(everything, { language: "en", limit: 1, ...(cursor ? { cursor } : {}) }),
    mine: cursor => one.listMyComments(everything, { limit: 1, ...(cursor ? { cursor } : {}) }),
    contributors: cursor => one.listContributors(everything, { language: "en", limit: 1, ...(cursor ? { cursor } : {}) }),
    published: cursor => one.listPublished(everything, { language: "en", limit: 1, ...(cursor ? { cursor } : {}) }),
    "published by a contributor": cursor => one.listPublished(everything, { language: "en", contributor: people[0]!, limit: 1, ...(cursor ? { cursor } : {}) }),
  }
  for (const [name, list] of Object.entries(listings)) {
    const { cursor } = unwrap(await list())
    const at = (t: string) => list(forged({ ...opened(cursor!), t }))
    expect((await at("2024-02-29T00:00:00.000000Z")).ok, name).toBe(true)
    for (const day of ["2026-02-29", "2026-02-30", "2026-02-31", "2026-04-31", "2026-13-01", "2026-00-10", "0000-01-01"]) {
      expect(paths(await at(`${day}T00:00:00.000000Z`)), `${name} ${day}`).toEqual(["cursor"])
    }
    for (const time of ["24:00:00", "23:60:00", "23:59:60"]) expect(paths(await at(`2026-01-01T${time}.000000Z`)), `${name} ${time}`).toEqual(["cursor"])
  }
})
