import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import type { Context } from "../src/index.ts"
import { code, community, count, createCommunityWorld, eventsOf, follow, hold, outsideTransactions, paths, readerActions, refusal, rowOf, untilBlocked, type Community, type CommunityWorld, type Service } from "./support/community.ts"
import { unwrap } from "./support/world.ts"

let w: CommunityWorld
let one: Service
let two: Service
beforeAll(async () => { w = await createCommunityWorld(); [one, two] = w.services as [Service, Service] })
afterAll(async () => { expect(w.world.lockViolations).toEqual([]); await w?.close() })

const publisher = [...readerActions, "comment.publish"] as const
const input = (c: Community, fields = {}) => ({ postId: c.postId, language: "en", requestId: randomUUID(), body: "Nice post", displayName: "Leo", ...fields })
const requests = (since: number) => w.world.policy.requests.slice(since).map(request => request.action)

it("M04: an approved comment is born with a decision of the policy, its place in the listing and both events", async () => {
  const c = await community(w)
  const author = c.person([...publisher])
  const { commentId } = await c.comment(author)
  const row = await rowOf(w, commentId)
  expect(row.first_approved_at).toEqual(row.created_at)
  const [exact] = await w.world.db.fresh("SELECT first_approved_at = created_at AS same FROM scriptum_comments WHERE id = $1", [commentId])
  expect(exact).toEqual({ same: true })
  const moderator = c.moderator()
  const { decisions } = unwrap(await one.getCommentHistory(moderator, { commentId }))
  expect(decisions).toMatchObject([{ origin: "policy", actorId: null, decision: "approve", fromState: null, toState: "approved", reason: null, note: null }])
  const events = await eventsOf(w, c.org.id, "comment.")
  expect(events.map(({ type, data }) => [type, data])).toEqual([
    ["comment.created", { commentId, postId: c.postId, language: "en", parentId: null, state: "approved" }],
    ["comment.moderated", { commentId, postId: c.postId, language: "en", decisionId: decisions[0]!.decisionId, decision: "approve", from: null, to: "approved" }],
  ])
  const pending = await c.comment(c.person())
  expect(pending.state).toBe("pending")
  expect((await rowOf(w, pending.commentId)).first_approved_at).toBeNull()
  // The discussion was created by the first comment, without an event of its own.
  expect(await w.world.db.fresh("SELECT status FROM scriptum_comment_threads WHERE organization_id = $1", [c.org.id])).toEqual([{ status: "open" }])
})

it("M04: preconditions refuse without a row: publication, discussion, parent and pending ceiling", async () => {
  const c = await community(w)
  const reader = c.person([...publisher])
  const refused = async (fields: object, by: Context = reader) => code(await one.createComment(by, input(c, fields)))
  expect(await refused({ language: "es" })).toBe("not_found")
  expect(await refused({ postId: randomUUID() })).toBe("not_found")
  const parent = await c.approved()
  const reply = await c.approved(undefined, { parentId: parent })
  const removed = await c.approved(reader)
  await c.approved(undefined, { parentId: removed })
  unwrap(await one.withdrawComment(reader, { commentId: removed, confirm: true }))
  const rejected = await c.approved()
  unwrap(await one.moderateComment(c.moderator(), { commentId: rejected, expectedState: "approved", decision: "reject", reason: "abuse" }))
  const other = await community(w)
  const elsewhere = await c.publish()
  const parents = {
    reply, removed, rejected, unknown: randomUUID(), pending: (await c.comment(c.person())).commentId, "another language": await c.approved(undefined, { language: "pt-BR" }),
    "another post": await c.approved(undefined, { postId: elsewhere.postId }), "another organization": await other.approved(),
  }
  const before = await count(w, "scriptum_comments", c.org.id)
  const messages = new Set<string>()
  for (const [name, parentId] of Object.entries(parents)) {
    const error = refusal(await one.createComment(reader, input(c, { parentId })))
    expect(error.code, name).toBe("conflict")
    messages.add(error.message)
  }
  expect(messages.size).toBe(1)
  const eager = c.person()
  for (let n = 0; n < 20; n++) await c.comment(eager)
  expect(await refused({}, eager)).toBe("conflict")
  // The ceiling keeps the queue short, so it does not stop a comment that will not enter it.
  w.world.policy.grant(c.org.id, `actor:${eager.actor.id}`, ["comment.publish"], ["en"])
  expect(unwrap(await one.createComment(eager, input(c))).state).toBe("approved")
  unwrap(await one.setCommentThread(c.moderator(), { postId: c.postId, language: "en", status: "closed", expectedStatus: "open" }))
  expect(await refused({})).toBe("conflict")
  expect(await count(w, "scriptum_comments", c.org.id)).toBe(before + 21)
})

it("M04: the text is normalized and bounded before anybody is asked", async () => {
  const c = await community(w)
  const reader = c.person()
  const before = w.world.policy.requests.length
  const asked = w.asked.length
  for (const [fields, path] of [
    [{ requestId: "   " }, "requestId"], [{ requestId: "x".repeat(201) }, "requestId"], [{ requestId: "a\nb" }, "requestId"], [{ body: " \n " }, "body"], [{ body: "a\tb" }, "body"], [{ body: "a\r\nb" }, "body"],
    [{ body: "x".repeat(5_001) }, "body"], [{ body: "\ud800" }, "body"], [{ displayName: "" }, "displayName"], [{ displayName: "a\nb" }, "displayName"], [{ displayName: "x".repeat(101) }, "displayName"], [{ language: "fr" }, "language"],
  ] as const) expect(paths(await one.createComment(reader, input(c, fields))), path).toEqual([path])
  expect([w.world.policy.requests.length, w.asked.length]).toEqual([before, asked])
  const { commentId } = await c.comment(reader, { requestId: " cafe\u0301 ", body: " um\ncafe\u0301 ", displayName: " Jose\u0301 " })
  expect(await rowOf(w, commentId)).toMatchObject({ request_id: "café", body: "um\ncafé", display_name: "José" })
  expect(await c.comment(reader, { requestId: "café", body: "um\ncafé", displayName: "José" })).toMatchObject({ commentId, created: false })
})

it("M04: a repeated request returns its comment after the basic policy only, whatever changed since", async () => {
  const c = await community(w)
  const author = c.person()
  const sent = input(c)
  const { commentId } = unwrap(await one.createComment(author, sent))
  unwrap(await one.setCommentThread(c.moderator(), { postId: c.postId, language: "en", status: "closed", expectedStatus: "open" }))
  unwrap(await one.unpublish(c.editor, { postId: c.postId, language: "en", expectedPublishedRevisionId: c.revisions.en }))
  const events = (await eventsOf(w, c.org.id, "comment.")).length
  const since = w.world.policy.requests.length
  expect(await two.createComment(author, sent)).toEqual({ ok: true, value: { commentId, state: "pending", created: false, removal: null } })
  expect(requests(since)).toEqual(["comment.create", "publication.read"])
  expect(refusal(await one.createComment(author, { ...sent, body: "Other" }))).toEqual({ code: "key_conflict", message: expect.any(String), retryable: false })
  expect(await eventsOf(w, c.org.id, "comment.")).toHaveLength(events)
  // The same key of another person is another request.
  expect(code(await one.createComment(c.person(), sent))).toBe("not_found")
  await w.world.policy.revoke(c.org.id, `actor:${author.actor.id}`, ["publication.read"], ["en"])
  expect(code(await one.createComment(author, sent))).toBe("access_denied")
})

it.each(["not removed", "withdrawn", "redacted"] as const)("M04: a request reused for another resource reveals nothing of a comment that is %s, nor asks about it", async removal => {
  const c = await community(w)
  const author = c.person(readerActions, ["en"])
  const sent = input(c)
  const { commentId } = unwrap(await one.createComment(author, sent))
  if (removal === "withdrawn") unwrap(await one.withdrawComment(author, { commentId, confirm: true }))
  if (removal === "redacted") unwrap(await one.redactComment(c.moderator(), { commentId, reason: "legal", confirm: true }))
  if (removal !== "not removed") {
    expect(unwrap(await one.createComment(author, { ...sent, body: "Anything" }))).toEqual({ commentId, state: "pending", created: false, removal })
  }
  w.world.policy.grant(c.org.id, `actor:${author.actor.id}`, readerActions, ["pt-BR"])
  await w.world.policy.revoke(c.org.id, `actor:${author.actor.id}`, readerActions, ["en"])
  const elsewhere = await c.publish({}, "pt-BR")
  for (const place of [{ language: "pt-BR" }, { postId: elsewhere.postId, language: "pt-BR" }, { language: "pt-BR", parentId: randomUUID() }]) {
    const since = w.world.policy.requests.length
    const error = refusal(await one.createComment(author, { ...sent, ...place }))
    expect(error.code).toBe("key_conflict")
    expect(JSON.stringify(error)).not.toMatch(new RegExp(`${commentId}|pending|withdrawn|redacted|${c.postId}`))
    expect(w.world.policy.requests.slice(since).every(request => request.language === "pt-BR")).toBe(true)
    expect(requests(since)).toEqual(["comment.create", "publication.read"])
  }
  expect(await count(w, "scriptum_comments", c.org.id)).toBe(1)
})

it("M04: the policy is asked outside every transaction, and `comment.publish` only for a new comment", async () => {
  const c = await community(w)
  const author = c.person([...publisher])
  const since = w.world.policy.requests.length
  await outsideTransactions(w, async () => unwrap(await one.createComment(author, input(c))))
  const asked = w.world.policy.requests.slice(since)
  expect(asked.map(request => request.action)).toEqual(["comment.create", "publication.read", "comment.publish"])
  expect(new Set(asked.map(request => request.policyVersion)).size).toBe(1)
})

it.each(["same", "different"] as const)("M04: two calls with one request and %s content make one comment, even with a ceiling of one", async kind => {
  const c = await community(w)
  w.settings.set(c.org.id, { limits: { commentsPerAuthorPending: 1 } })
  const author = c.person()
  const sent = input(c)
  await c.comment(c.person()) // the discussion exists, so nobody waits for the row of the other
  // Both know nothing of each other until they stop before the lock of the pending comments.
  const holds = [hold(w, "lockPending", 0), hold(w, "lockPending", 1)]
  const calls = [one.createComment(author, sent), two.createComment(author, kind === "same" ? sent : { ...sent, body: "Other" })]
  await Promise.all(holds.map(({ arrived }) => arrived))
  for (const { release } of holds) release()
  const results = await Promise.all(calls)
  const created = results.filter(result => result.ok && result.value.created)
  expect(created).toHaveLength(1)
  const other = results.find(result => !(result.ok && result.value.created))!
  if (kind === "same") expect(other).toMatchObject({ ok: true, value: { created: false, commentId: unwrap(created[0]!).commentId } })
  else expect(code(other)).toBe("key_conflict")
  expect(await count(w, "scriptum_comments", c.org.id)).toBe(2)
})

it.each(["closed", "unpublished"] as const)("M04: a discussion %s between the two phases still answers a request that another call stored", async change => {
  for (const stored of [true, false]) {
    const c = await community(w)
    const author = c.person()
    const sent = input(c)
    const paused = hold(w, "lockPost", 0, args => args[1] === c.postId && args[2] === "share")
    const late = one.createComment(author, sent)
    await paused.arrived
    const winner = stored ? unwrap(await two.createComment(author, sent)) : null
    if (change === "closed") unwrap(await two.setCommentThread(c.moderator(), { postId: c.postId, language: "en", status: "closed", expectedStatus: "open" }))
    else unwrap(await two.unpublish(c.editor, { postId: c.postId, language: "en", expectedPublishedRevisionId: c.revisions.en }))
    paused.release()
    if (winner) expect(await late).toEqual({ ok: true, value: { ...winner, created: false } })
    else expect(code(await late)).toBe(change === "closed" ? "conflict" : "not_found")
    expect(await count(w, "scriptum_comments", c.org.id)).toBe(stored ? 1 : 0)
  }
})

it.each(["before the lookup", "before the write"] as const)("M04: a policy version that moves %s asks again, up to three times, and never writes under an old decision", async place => {
  const calls = place === "before the lookup" ? 1 : 2
  for (const moves of [1, 3]) {
    const c = await community(w)
    const author = c.person([...publisher])
    let seen = 0
    let moved = 0
    w.world.before = async (method, _, args) => {
      if (method !== "lockCommenter" || args[0] !== c.org.id) return
      seen += 1
      if (seen % calls === 0 && moved < moves) { moved += 1; seen = 0; await two.advancePolicyVersion(c.org.id) }
    }
    const since = w.world.policy.requests.length
    const result = await one.createComment(author, input(c))
    w.world.before = undefined
    const basics = requests(since).filter(action => action === "comment.create").length
    if (moves === 1) {
      expect(result).toMatchObject({ ok: true, value: { created: true } })
      expect(basics).toBe(2)
    } else {
      expect(refusal(result)).toMatchObject({ code: "unavailable", retryable: true })
      expect(basics).toBe(3)
      expect(await count(w, "scriptum_comments", c.org.id)).toBe(0)
    }
  }
})

it("M04: a revocation between the decision and the write is seen: no comment, or a pending one when only `comment.publish` is gone", async () => {
  for (const [action, expected] of [["comment.create", "access_denied"], ["publication.read", "access_denied"], ["comment.publish", "pending"]] as const) {
    const c = await community(w)
    const author = c.person([...publisher])
    let locks = 0
    w.world.before = async (method, _, args) => {
      if (method === "lockCommenter" && args[0] === c.org.id && ++locks === 2) await w.world.policy.revoke(c.org.id, `actor:${author.actor.id}`, [action], ["en"])
    }
    const result = await one.createComment(author, input(c))
    w.world.before = undefined
    if (expected === "pending") expect(result).toMatchObject({ ok: true, value: { state: "pending" } })
    else expect(code(result)).toBe(expected)
    expect(await count(w, "scriptum_comments", c.org.id)).toBe(expected === "pending" ? 1 : 0)
  }
})

it("M04: two first comments create one discussion, and a close that crosses the first comment has one winner", async () => {
  const c = await community(w)
  const holds = [hold(w, "insertCommentThread", 0), hold(w, "insertCommentThread", 1)]
  const calls = [one.createComment(c.person(), input(c)), two.createComment(c.person(), input(c))]
  await Promise.all(holds.map(({ arrived }) => arrived))
  for (const { release } of holds) release()
  for (const result of await Promise.all(calls)) unwrap(result)
  expect(await count(w, "scriptum_comment_threads", c.org.id)).toBe(1)
  expect(await count(w, "scriptum_comments", c.org.id)).toBe(2)

  for (const first of ["comment", "close"] as const) {
    const d = await community(w)
    const close = () => two.setCommentThread(d.moderator(), { postId: d.postId, language: "en", status: "closed", expectedStatus: "open" })
    // The winner stops with its row of the discussion already written.
    const paused = first === "comment" ? hold(w, "lockPending", 0) : hold(w, "insertEvent", 1)
    const commenting = first === "comment" ? one.createComment(d.person(), input(d)) : null
    const closing = first === "close" ? close() : null
    await paused.arrived
    const second = first === "comment" ? close() : one.createComment(d.person(), input(d))
    await untilBlocked(w)
    paused.release()
    const outcome = await second
    if (first === "comment") { unwrap(await commenting!); expect(outcome.ok).toBe(true) } else { unwrap(await closing!); expect(code(outcome)).toBe("conflict") }
    expect(await count(w, "scriptum_comments", d.org.id)).toBe(first === "comment" ? 1 : 0)
    expect(await w.world.db.fresh("SELECT status FROM scriptum_comment_threads WHERE organization_id = $1", [d.org.id])).toEqual([{ status: "closed" }])
  }
})

it("M04: my comments are only mine and not removed, with exact keys, exact pages and the post in the policy request", async () => {
  const c = await community(w)
  const author = c.person()
  await c.comment(c.person())
  const own = [await c.comment(author), await c.comment(author, { language: "pt-BR" }), await c.comment(author), await c.comment(author)]
  unwrap(await one.moderateComment(c.moderator(), { commentId: own[0]!.commentId, expectedState: "pending", decision: "reject", reason: "spam", note: "PRIVATE" }))
  unwrap(await one.withdrawComment(author, { commentId: own[3]!.commentId, confirm: true }))
  // Microseconds apart inside one millisecond: only the exact position separates them.
  await w.world.db.fresh("SET session_replication_role = replica; UPDATE scriptum_comments SET created_at = timestamptz '2026-01-01 00:00:00.123Z' + (CASE id WHEN '" + own[0]!.commentId + "' THEN 1 WHEN '" + own[1]!.commentId + "' THEN 2 ELSE 3 END) * interval '1 microsecond' WHERE author_id = '" + author.actor.id + "'")
  const pages = await follow(cursor => one.listMyComments(author, { limit: 1, cursor }))
  expect(pages.map(page => page.map(item => [item.commentId, item.state]))).toEqual([[[own[0]!.commentId, "rejected"]], [[own[1]!.commentId, "pending"]], [[own[2]!.commentId, "pending"]]])
  expect(Object.keys(pages[0]![0]!).sort()).toEqual(["approvedAt", "body", "commentId", "createdAt", "displayName", "language", "onRevisionId", "parentId", "postId", "state"])
  expect(JSON.stringify(pages)).not.toMatch(/PRIVATE|spam/)

  let since = w.world.policy.requests.length
  unwrap(await one.listMyComments(author, { postId: c.postId }))
  expect(w.world.policy.requests.slice(since).map(({ action, language, postId }) => [action, language, postId])).toEqual(["en", "pt-BR", "es"].map(language => ["comment.read.own", language, c.postId]))
  since = w.world.policy.requests.length
  unwrap(await one.listMyComments(author, { language: "en" }))
  expect(w.world.policy.requests.slice(since)).toHaveLength(1)
  expect(w.world.policy.requests[since]).not.toHaveProperty("postId")
  expect(unwrap(await one.listMyComments(author, { postId: randomUUID() })).items).toEqual([])
  await w.world.policy.revoke(c.org.id, `actor:${author.actor.id}`, ["comment.read.own"], ["en"])
  expect(code(await one.listMyComments(author, { language: "en" }))).toBe("access_denied")
  expect(unwrap(await one.listMyComments(author, {})).items.map(item => item.language)).toEqual(["pt-BR"])
  const { cursor } = unwrap(await one.listMyComments(c.person(readerActions, ["en", "pt-BR", "es"], author.actor.id), { limit: 1 }))
  expect(code(await one.listMyComments(author, { limit: 1, cursor, language: "pt-BR" }))).toBe("invalid_input")
})

it("M04/A13: settings that got stricter keep the requests that were accepted and refuse only new ones", async () => {
  const c = await community(w)
  const author = c.person([...publisher])
  const parentId = await c.approved()
  const sent = input(c, { parentId, body: "A longer body", displayName: "Leonardo" })
  const { commentId } = unwrap(await one.createComment(author, sent))
  w.settings.set(c.org.id, { replies: "none", limits: { commentBody: 5, displayName: 5 } })
  expect(await one.createComment(author, sent)).toMatchObject({ ok: true, value: { commentId, created: false } })
  expect(code(await one.createComment(author, { ...sent, body: "Another long body" }))).toBe("key_conflict")
  const since = w.world.policy.requests.length
  expect(paths(await one.createComment(author, { ...sent, requestId: "new" })).sort()).toEqual(["body", "displayName", "parentId"])
  expect(requests(since)).toEqual(["comment.create", "publication.read"])
  await w.world.policy.revoke(c.org.id, `actor:${author.actor.id}`, ["comment.create"], ["en"])
  for (const requestId of ["new", sent.requestId]) expect(code(await one.createComment(author, { ...sent, requestId }))).toBe("access_denied")
  // Above the ceiling of the host nobody is asked, not even whether the request exists.
  expect(paths(await one.createComment(author, { ...sent, body: "x".repeat(5_001) }))).toEqual(["body"])
})
