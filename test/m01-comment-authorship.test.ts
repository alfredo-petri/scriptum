import { afterAll, beforeAll, expect, it } from "vitest"
import { code, community, count, createCommunityWorld, hold, rowOf, type CommunityWorld } from "./support/community.ts"
import { unwrap } from "./support/world.ts"

let w: CommunityWorld
beforeAll(async () => { w = await createCommunityWorld() })
afterAll(async () => { expect(w.world.lockViolations).toEqual([]); await w?.close() })

it("M01: a comment belongs to its author, post and language; one moderation decision wins, and its history cannot change", async () => {
  const [one, two] = w.services as [CommunityWorld["services"][0], CommunityWorld["services"][0]]
  const [a, b] = [await community(w), await community(w)]
  const reader = a.person()
  const input = { postId: a.postId, language: "pt-BR", requestId: "r-1", body: "Muito bom", displayName: "Leo" }
  const created = await one.createComment(reader, input)
  expect(created).toMatchObject({ ok: true, value: { state: "pending", created: true, removal: null } })
  const { commentId } = unwrap(created)
  expect(await rowOf(w, commentId)).toMatchObject({ author_id: reader.actor.id, language: "pt-BR", state: "pending", on_revision_id: a.revisions["pt-BR"], first_approved_at: null })
  expect(code(await one.createComment(reader, { ...input, requestId: "r-2", authorId: "other" } as never))).toBe("invalid_input")
  expect(await count(w, "scriptum_comments", a.org.id)).toBe(1)

  const listed = async (ctx: typeof reader, postId: string, language: string) => unwrap(await one.listComments(ctx, { postId, language })).items.map(item => item.commentId)
  for (const language of ["pt-BR", "en"]) expect(await listed(reader, a.postId, language)).toEqual([])

  const inEnglish = a.moderator(["en"])
  expect(code(await one.moderateComment(inEnglish, { commentId, expectedState: "pending", decision: "approve" }))).toBe("access_denied")
  const [first, second] = [a.moderator(["pt-BR"]), a.moderator(["pt-BR"])]
  // Both read `pending` and stop before the lock of the comment; the first one goes on alone.
  const [holdFirst, holdSecond] = [hold(w, "getComment", 0, args => args[2] === "update"), hold(w, "getComment", 1, args => args[2] === "update")]
  const deciding = one.moderateComment(first, { commentId, expectedState: "pending", decision: "approve" })
  const losing = two.moderateComment(second, { commentId, expectedState: "pending", decision: "reject", reason: "spam" })
  await Promise.all([holdFirst.arrived, holdSecond.arrived])
  holdFirst.release()
  expect(await deciding).toMatchObject({ ok: true, value: { state: "approved" } })
  holdSecond.release()
  expect(code(await losing)).toBe("conflict")

  const history = unwrap(await one.getCommentHistory(first, { commentId }))
  expect(history.decisions).toMatchObject([{ origin: "human", actorId: first.actor.id, decision: "approve", fromState: "pending", toState: "approved" }])
  expect(await listed(reader, a.postId, "pt-BR")).toEqual([commentId])
  expect(await listed(reader, a.postId, "en")).toEqual([])
  expect(await listed(b.person(), b.postId, "pt-BR")).toEqual([])

  for (const change of ["UPDATE scriptum_comment_decisions SET decision = 'redact'", "DELETE FROM scriptum_comment_decisions"]) {
    await expect(w.world.db.fresh(`${change} WHERE comment_id = $1`, [commentId])).rejects.toThrow(/scriptum/)
  }
  const stranger = b.moderator()
  expect(code(await one.moderateComment(stranger, { commentId, expectedState: "approved", decision: "reject", reason: "spam" }))).toBe("not_found")
  expect(code(await one.getCommentHistory(stranger, { commentId }))).toBe("not_found")
})
