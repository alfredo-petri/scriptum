import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import { code, community, count, createCommunityWorld, eventsOf, hold, paths, readerActions, refusal, rowOf, untilBlocked, type CommunityWorld, type Service } from "./support/community.ts"
import { unwrap } from "./support/world.ts"

let w: CommunityWorld
let one: Service
let two: Service
beforeAll(async () => { w = await createCommunityWorld(); [one, two] = w.services as [Service, Service] })
afterAll(async () => { expect(w.world.lockViolations).toEqual([]); await w?.close() })
const gone = { body: null, display_name: null, request_hash: null }

it.each(["decision", "withdrawal"] as const)("M05: a decision and a withdrawal of the same comment have one order when the %s commits first", async first => {
  const c = await community(w)
  const [author, moderator] = [c.person(), c.moderator()]
  const { commentId } = await c.comment(author)
  const decide = (service: Service) => service.moderateComment(moderator, { commentId, expectedState: "pending", decision: "approve", note: "PRIVATE" })
  const withdraw = (service: Service) => service.withdrawComment(author, { commentId, confirm: true })
  const paused = hold(w, "insertEvent", 0)
  const winner = first === "decision" ? decide(one) : withdraw(one)
  await paused.arrived
  const loser = first === "decision" ? withdraw(two) : decide(two)
  await untilBlocked(w)
  paused.release()
  expect((await winner).ok).toBe(true)
  // The author may still take back what was approved meanwhile; nobody decides on what is gone.
  if (first === "decision") expect((await loser).ok).toBe(true)
  else expect(code(await loser)).toBe("conflict")
  expect(await rowOf(w, commentId)).toMatchObject({ ...gone, removal: "withdrawn", state: first === "decision" ? "approved" : "pending" })
  const { decisions } = unwrap(await one.getCommentHistory(moderator, { commentId }))
  expect(decisions.map(({ decision, note }) => [decision, note])).toEqual(first === "decision" ? [["approve", null]] : [])
  expect((await eventsOf(w, c.org.id, "comment.")).map(event => event.type)).toEqual(["comment.created", ...(first === "decision" ? ["comment.moderated"] : []), "comment.removed"])
})

it.each(["reply", "rejection"] as const)("M05: a reply and the rejection of its parent have one order when the %s commits first", async first => {
  const c = await community(w)
  const parentId = await c.approved()
  const [replier, moderator] = [c.person(), c.moderator()]
  const reply = (service: Service) => service.createComment(replier, { postId: c.postId, language: "en", requestId: "r", parentId, body: "Yes", displayName: "Bia" })
  const reject = (service: Service) => service.moderateComment(moderator, { commentId: parentId, expectedState: "approved", decision: "reject", reason: "abuse" })
  const paused = hold(w, "insertEvent", 0)
  const winner = first === "reply" ? reply(one) : reject(one)
  await paused.arrived
  const loser = first === "reply" ? reject(two) : reply(two)
  await untilBlocked(w)
  paused.release()
  expect((await winner).ok).toBe(true)
  if (first === "reply") expect((await loser).ok).toBe(true)
  else expect(code(await loser)).toBe("conflict")
  expect(await count(w, "scriptum_comments", c.org.id)).toBe(first === "reply" ? 2 : 1)
})

it.each(["unpublish", "close"] as const)("M05: a comment and %s wait for each other, in both orders, over an explicit discussion", async change => {
  for (const first of ["comment", "change"] as const) {
    const c = await community(w)
    const moderator = c.moderator()
    unwrap(await one.setCommentThread(moderator, { postId: c.postId, language: "en", status: "open", expectedStatus: "open" }))
    const comment = (service: Service) => service.createComment(c.person(), { postId: c.postId, language: "en", requestId: "r", body: "Hi", displayName: "Leo" })
    const alter = (service: Service) => change === "unpublish"
      ? service.unpublish(c.editor, { postId: c.postId, language: "en", expectedPublishedRevisionId: c.revisions.en })
      : service.setCommentThread(moderator, { postId: c.postId, language: "en", status: "closed", expectedStatus: "open" })
    const paused = hold(w, "insertEvent", 0)
    const winner = first === "comment" ? comment(one) : alter(one)
    await paused.arrived
    const loser = first === "comment" ? alter(two) : comment(two)
    await untilBlocked(w)
    paused.release()
    expect((await winner).ok).toBe(true)
    const outcome = await loser
    if (first === "comment") expect(outcome.ok).toBe(true)
    else expect(code(outcome)).toBe(change === "unpublish" ? "not_found" : "conflict")
    expect(await count(w, "scriptum_comments", c.org.id)).toBe(first === "comment" ? 1 : 0)
  }
})

it("M05: a moderator who loses the right between the decision and the write changes nothing", async () => {
  const c = await community(w)
  const { commentId } = await c.comment(c.person())
  const commands = {
    moderateComment: (ctx: ReturnType<typeof c.moderator>) => one.moderateComment(ctx, { commentId, expectedState: "pending", decision: "approve" }),
    redactComment: (ctx: ReturnType<typeof c.moderator>) => one.redactComment(ctx, { commentId, reason: "legal", confirm: true }),
    setCommentThread: (ctx: ReturnType<typeof c.moderator>) => one.setCommentThread(ctx, { postId: c.postId, language: "en", status: "closed", expectedStatus: "open" }),
  }
  const before = [await rowOf(w, commentId), await eventsOf(w, c.org.id)]
  for (const [name, command] of Object.entries(commands)) {
    const moderator = c.moderator()
    const paused = hold(w, "lockPolicyVersion", 0)
    const running = command(moderator)
    await paused.arrived
    await w.world.policy.revoke(c.org.id, `actor:${moderator.actor.id}`, ["comment.moderate"], ["en"])
    paused.release()
    expect(code(await running), name).toBe("access_denied")
  }
  expect([await rowOf(w, commentId), await eventsOf(w, c.org.id)]).toEqual(before)
})

it("M05: a redaction needs a reason from the list, erases the content and the notes, and keeps the state and the history", async () => {
  const c = await community(w)
  const moderator = c.moderator()
  const { commentId } = await c.comment(c.person())
  unwrap(await one.moderateComment(moderator, { commentId, expectedState: "pending", decision: "approve", reason: "other", note: "PRIVATE" }))
  for (const [input, path] of [[{ commentId, confirm: true }, "reason"], [{ commentId, reason: "rude", confirm: true }, "reason"], [{ commentId, reason: "legal" }, "confirm"], [{ commentId, reason: "legal", confirm: false }, "confirm"]] as const) {
    expect(paths(await one.redactComment(moderator, input as never))).toEqual([path])
  }
  const { decisionId } = unwrap(await one.redactComment(moderator, { commentId, reason: "legal", confirm: true }))
  expect(await rowOf(w, commentId)).toMatchObject({ ...gone, removal: "redacted", state: "approved" })
  const history = unwrap(await one.getCommentHistory(moderator, { commentId }))
  expect(history).toMatchObject({ state: "approved", removal: "redacted", authorErased: false })
  expect(history.decisions.map(({ decision, fromState, toState, reason, note }) => [decision, fromState, toState, reason, note])).toEqual([
    ["approve", "pending", "approved", "other", null], ["redact", "approved", "approved", "legal", null],
  ])
  expect((await eventsOf(w, c.org.id, "comment.")).slice(-2).map(({ type, data }) => [type, data])).toEqual([
    ["comment.moderated", { commentId, postId: c.postId, language: "en", decisionId, decision: "redact", from: "approved", to: "approved", reason: "legal" }],
    ["comment.removed", { commentId, postId: c.postId, language: "en", removal: "redacted" }],
  ])
  for (const again of [one.redactComment(moderator, { commentId, reason: "spam", confirm: true }), one.moderateComment(moderator, { commentId, expectedState: "approved", decision: "reject", reason: "spam" })]) expect(code(await again)).toBe("conflict")
})

it("M05: decisions name the state they start from; a rejection needs a reason and a note is private", async () => {
  const c = await community(w)
  const moderator = c.moderator()
  const { commentId } = await c.comment(c.person())
  const decide = (input: object) => one.moderateComment(moderator, { commentId, expectedState: "pending", decision: "approve", ...input } as never)
  expect(paths(await decide({ decision: "reject" }))).toEqual(["reason"])
  expect(paths(await decide({ note: "x".repeat(1_001) }))).toEqual(["note"])
  for (const input of [{ expectedState: "approved", decision: "reject", reason: "spam" }, { expectedState: "rejected" }]) expect(code(await decide(input))).toBe("conflict")
  unwrap(await decide({ decision: "reject", reason: "spam", note: "PRIVATE" }))
  const [first] = [(await rowOf(w, commentId)).first_approved_at]
  expect(first).toBeNull()
  unwrap(await decide({ expectedState: "rejected" }))
  const approvedAt = (await rowOf(w, commentId)).first_approved_at
  unwrap(await decide({ expectedState: "approved", decision: "reject", reason: "abuse" }))
  unwrap(await decide({ expectedState: "rejected" }))
  expect((await rowOf(w, commentId)).first_approved_at).toEqual(approvedAt)
  expect(code(await decide({ expectedState: "approved" }))).toBe("conflict")
  expect(JSON.stringify([await eventsOf(w, c.org.id), w.world.telemetry])).not.toContain("PRIVATE")
})

it("M08: a report is one per person, never changes the comment, and answers the same whatever happened later", async () => {
  const c = await community(w)
  const commentId = await c.approved()
  const [first, second] = [c.person(), c.person()]
  const events = (await eventsOf(w, c.org.id)).length
  const { reportId } = unwrap(await one.reportComment(first, { commentId, reason: "spam" }))
  const again = () => one.reportComment(first, { commentId, reason: "abuse" })
  expect(unwrap(await again())).toEqual({ reportId, created: false })
  const moderator = c.moderator()
  unwrap(await one.moderateComment(moderator, { commentId, expectedState: "approved", decision: "reject", reason: "spam" }))
  expect(unwrap(await again())).toEqual({ reportId, created: false })
  expect(code(await one.reportComment(second, { commentId, reason: "spam" }))).toBe("conflict")
  unwrap(await one.moderateComment(moderator, { commentId, expectedState: "rejected", decision: "approve" }))
  unwrap(await one.unpublish(c.editor, { postId: c.postId, language: "en", expectedPublishedRevisionId: c.revisions.en }))
  expect(unwrap(await again())).toEqual({ reportId, created: false })
  expect(code(await one.reportComment(second, { commentId, reason: "spam" }))).toBe("conflict")
  expect(await w.world.db.fresh("SELECT reporter_id, reason FROM scriptum_comment_reports WHERE organization_id = $1", [c.org.id])).toEqual([{ reporter_id: first.actor.id, reason: "spam" }])
  // Only the two decisions and the withdrawal of the publication were announced.
  expect((await eventsOf(w, c.org.id)).slice(events).map(event => event.type)).toEqual(["comment.moderated", "comment.moderated", "publication.unpublished"])
})

it("M08: a refused reader learns nothing about the comment, and leaves no report", async () => {
  const c = await community(w)
  const author = c.person([...readerActions, "comment.publish"])
  const [visible, removed] = [await c.approved(author), await c.approved(author)]
  unwrap(await one.withdrawComment(author, { commentId: removed, confirm: true }))
  const hidden = (await c.comment(c.person())).commentId
  const answers = new Set<string>()
  for (const missing of ["comment.report", "publication.read"] as const) {
    const reader = c.person(readerActions.filter(action => action !== missing))
    for (const commentId of [visible, removed, hidden]) answers.add(JSON.stringify(refusal(await one.reportComment(reader, { commentId, reason: "spam" }))))
  }
  expect([...answers]).toEqual([JSON.stringify({ code: "access_denied", message: "Access denied", retryable: false })])
  expect(await count(w, "scriptum_comment_reports", c.org.id)).toBe(0)
  for (const commentId of [removed, hidden]) expect(code(await one.reportComment(c.person(), { commentId, reason: "spam" }))).toBe("conflict")
})

it("M08: two reports of one person at the same time make one row with the first reason", async () => {
  const c = await community(w)
  const commentId = await c.approved()
  const reader = c.person()
  const holds = [hold(w, "insertReport", 0), hold(w, "insertReport", 1)]
  const calls = [one.reportComment(reader, { commentId, reason: "spam" }), two.reportComment(reader, { commentId, reason: "abuse" })]
  await Promise.all(holds.map(({ arrived }) => arrived))
  holds[0]!.release()
  const first = unwrap(await calls[0]!)
  holds[1]!.release()
  expect(first.created).toBe(true)
  expect(unwrap(await calls[1]!)).toEqual({ reportId: first.reportId, created: false })
  expect(await w.world.db.fresh("SELECT reason FROM scriptum_comment_reports WHERE organization_id = $1", [c.org.id])).toEqual([{ reason: "spam" }])
})

it("M08: the history has exact keys, every decision in order and the number of reports by reason", async () => {
  const c = await community(w)
  const commentId = await c.approved()
  const moderator = c.moderator()
  const read = async () => unwrap(await one.getCommentHistory(moderator, { commentId }))
  expect((await read()).reportsByReason).toEqual({})
  for (const reason of ["spam", "abuse", "spam"] as const) unwrap(await one.reportComment(c.person(), { commentId, reason }))
  const history = await read()
  expect(history.reportsByReason).toEqual({ spam: 2, abuse: 1 })
  expect(Object.keys(history).sort()).toEqual(["authorErased", "commentId", "decisions", "language", "postId", "removal", "reportsByReason", "state"])
  expect(Object.keys(history.decisions[0]!).sort()).toEqual(["actorId", "createdAt", "decision", "decisionId", "fromState", "note", "origin", "reason", "toState"])
  expect(code(await one.getCommentHistory(moderator, { commentId: randomUUID() }))).toBe("not_found")
})
