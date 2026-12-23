import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import type { Context } from "../src/index.ts"
import { code, community, createCommunityWorld, eventsOf, hold, opened, paths, readerActions, refusal, rowOf, untilBlocked, type Community, type CommunityWorld, type Service } from "./support/community.ts"
import { unwrap } from "./support/world.ts"

let w: CommunityWorld
let one: Service
let two: Service
beforeAll(async () => { w = await createCommunityWorld(); [one, two] = w.services as [Service, Service] })
afterAll(async () => { expect(w.world.lockViolations).toEqual([]); await w?.close() })

const erase = (c: Community, actorId: string, limit?: number, service = one) => service.eraseCommenter({ organizationId: c.org.id, actorId, ...(limit === undefined ? {} : { limit }) })
/** Calls until nothing remains, as a host does; returns what every call answered. */
async function drain(c: Community, actorId: string, limit?: number) {
  const calls = []
  for (;;) {
    calls.push(unwrap(await erase(c, actorId, limit)))
    if (calls.at(-1)!.remaining === 0) return calls
    if (calls.length > 1_000) throw new Error("The erasure never ends")
  }
}

/** Everything about one person in an organization, with a text that is easy to find wherever it is left. */
async function scenario() {
  const c = await community(w)
  const leo = c.person([...readerActions, "comment.publish"], undefined, `leo-${randomUUID()}`)
  const [d1, d2, moderator] = [c.person(), c.person(), c.moderator()]
  const secret = (what: string) => `SECRET-${what}`
  const approved = await c.approved(leo, { requestId: secret("request-1"), body: secret("body"), displayName: secret("name") })
  const reply = await c.approved(c.person([...readerActions, "comment.publish"]), { parentId: approved, body: "A reply that stays", displayName: "Bia" })
  const withdrawn = await c.approved(leo, { body: secret("body"), displayName: secret("name") })
  const redacted = await c.approved(leo, { body: secret("body"), displayName: secret("name") })
  const slow = c.person(readerActions, undefined, leo.actor.id)
  await w.world.policy.revoke(c.org.id, `actor:${leo.actor.id}`, ["comment.publish"], ["en", "pt-BR", "es"])
  const pending = (await c.comment(slow, { requestId: secret("request-2"), body: secret("body"), displayName: secret("name") })).commentId
  unwrap(await one.moderateComment(moderator, { commentId: approved, expectedState: "approved", decision: "reject", reason: "other", note: secret("note") }))
  unwrap(await one.moderateComment(moderator, { commentId: approved, expectedState: "rejected", decision: "approve", note: secret("note") }))
  const others = await c.approved()
  for (const [by, commentId] of [[d1, approved], [d2, approved], [d1, others], [leo, others]] as const) unwrap(await one.reportComment(by, { commentId, reason: "spam" }))
  unwrap(await one.withdrawComment(leo, { commentId: withdrawn, confirm: true }))
  unwrap(await one.redactComment(moderator, { commentId: redacted, reason: "personal_data", confirm: true }))
  const linked = unwrap(await one.createContributor(c.editor, { name: "Leo Public", slug: "leo-public", actorId: leo.actor.id, language: "en", bio: "Public bio" })).contributorId
  w.world.policy.grant(c.org.id, `actor:${leo.actor.id}`, ["contributor.manage"], ["*"])
  const created = unwrap(await one.createContributor(leo, { name: "Someone", slug: "someone" })).contributorId
  const untouched = unwrap(await one.createContributor(c.editor, { name: "Ana", slug: "ana", actorId: c.editor.actor.id })).contributorId
  return { c, leo, d1, d2, moderator, approved, reply, withdrawn, redacted, pending, others, contributors: { linked, created, untouched } }
}

/** Table and column of every value of the database that contains one of the texts. */
async function traces(texts: string[]) {
  const tables = await w.world.db.fresh<{ name: string }>("SELECT relname AS name FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND relname LIKE 'scriptum%'")
  const found = new Set<string>()
  for (const { name } of tables) {
    const rows = await w.world.db.fresh<{ column: string }>(`SELECT DISTINCT f.key AS column FROM ${name} t, jsonb_each_text(to_jsonb(t)) f WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) s WHERE position(s IN f.value) > 0)`, [texts])
    for (const row of rows) found.add(`${name}.${row.column}`)
  }
  return [...found].sort()
}

it("M07: an erasure leaves anonymous rows, every reply and the whole moderation history", async () => {
  const s = await scenario()
  const { c, leo, moderator } = s
  const before = { events: (await eventsOf(w, c.org.id)).length, withdrawn: await rowOf(w, s.withdrawn), redacted: await rowOf(w, s.redacted) }
  const history = async (commentId: string) => unwrap(await one.getCommentHistory(moderator, { commentId }))
  const decisions = (await history(s.approved)).decisions
  const calls = [...await drain(c, leo.actor.id), ...await drain(c, s.d1.actor.id), ...await drain(c, s.d2.actor.id)]
  for (const call of calls) expect(Object.keys(call).sort()).toEqual(["comments", "remaining", "reports"])
  expect(calls).toEqual([
    { comments: 4, reports: 1, remaining: 2 }, { comments: 0, reports: 0, remaining: 0 }, { comments: 0, reports: 2, remaining: 0 }, { comments: 0, reports: 1, remaining: 0 },
  ])
  const erased = { author_id: null, request_id: null, request_hash: null, display_name: null, body: null, author_erased_at: expect.any(Date), removed_at: expect.any(Date) }
  expect(await rowOf(w, s.approved)).toMatchObject({ ...erased, removal: "erased", state: "approved" })
  expect(await rowOf(w, s.pending)).toMatchObject({ ...erased, removal: "erased", state: "pending" })
  for (const removal of ["withdrawn", "redacted"] as const) {
    const { state, removed_at } = before[removal]
    expect(await rowOf(w, s[removal])).toMatchObject({ ...erased, removal, state, removed_at })
  }

  // The reply of another person keeps its place under a marker that says nothing about who was there.
  const items = unwrap(await one.listComments(c.person(), { postId: c.postId, language: "en" })).items
  expect(items.find(item => item.commentId === s.approved)).toEqual({ commentId: s.approved, parentId: null, createdAt: expect.any(Date), onRevisionId: c.revisions.en, mine: false, removed: true })
  expect(items.find(item => item.commentId === s.reply)).toMatchObject({ parentId: s.approved, body: "A reply that stays" })
  expect(unwrap(await one.listComments(leo, { postId: c.postId, language: "en" })).items.every(item => !item.mine)).toBe(true)
  expect(unwrap(await one.listMyComments(leo, {})).items).toEqual([])
  const after = await history(s.approved)
  expect(after).toMatchObject({ removal: "erased", authorErased: true, reportsByReason: { spam: 2 } })
  expect(after.decisions).toEqual(decisions.map(decision => ({ ...decision, note: null })))
  expect((await history(s.others)).reportsByReason).toEqual({ spam: 2 })

  const contributors = await w.world.db.fresh<Record<string, unknown>>("SELECT id, name, slug, actor_id, created_by, state, version FROM scriptum_contributors WHERE organization_id = $1", [c.org.id])
  const byId = Object.fromEntries(contributors.map(({ id, ...row }) => [id, row]))
  expect(byId[s.contributors.linked]).toEqual({ name: "Leo Public", slug: "leo-public", actor_id: null, created_by: c.editor.actor.id, state: "active", version: 2 })
  expect(byId[s.contributors.created]).toEqual({ name: "Someone", slug: "someone", actor_id: null, created_by: null, state: "active", version: 2 })
  expect(byId[s.contributors.untouched]).toMatchObject({ actor_id: c.editor.actor.id, version: 1 })
  expect(await w.world.db.fresh("SELECT bio FROM scriptum_contributor_bios WHERE organization_id = $1", [c.org.id])).toEqual([{ bio: "Public bio" }])
  // A form that was open since before the erasure does not bring the link back.
  expect(code(await one.updateContributor(c.editor, { contributorId: s.contributors.linked, expectedVersion: 1, actorId: leo.actor.id }))).toBe("conflict")

  const events = (await eventsOf(w, c.org.id)).slice(before.events).map(({ type, data }) => [type, data.commentId ?? data.contributorId, data.removal])
  // Nothing about the contributor: next to these events, its public name would tell who wrote the comments.
  expect(events).toHaveLength(2)
  expect(events).toEqual(expect.arrayContaining([["comment.removed", s.approved, "erased"], ["comment.removed", s.pending, "erased"]]))
  expect(unwrap(await erase(c, leo.actor.id))).toEqual({ comments: 0, reports: 0, remaining: 0 })
  expect(await eventsOf(w, c.org.id)).toHaveLength(before.events + 2)
})

it("D-055: after the erasure no table, event, index, cursor, answer or telemetry holds personal data, nor anything that ties a row to the person", async () => {
  const s = await scenario()
  const { c, leo, moderator } = s
  const hashes = (await w.world.db.fresh<{ request_hash: string }>("SELECT request_hash FROM scriptum_comments WHERE author_id = $1 AND request_hash IS NOT NULL", [leo.actor.id])).map(row => row.request_hash)
  const personal = [leo.actor.id, s.d1.actor.id, s.d2.actor.id, "SECRET-", ...hashes]
  expect((await traces(personal)).length).toBeGreaterThan(5)
  for (const { actor } of [leo, s.d1, s.d2]) await drain(c, actor.id)

  // 1. No value of any table, the event log included.
  expect(await traces(personal)).toEqual([])
  // 2. What an erased row still says is its place, its state and when it went; no column is derived from the person.
  const kept = Object.entries(await rowOf(w, s.approved)).flatMap(([column, value]) => value === null ? [] : [column]).sort()
  expect(kept).toEqual(["author_erased_at", "created_at", "first_approved_at", "id", "language", "on_revision_id", "organization_id", "post_id", "removal", "removed_at", "state"])
  // 3. Indexes hold plain columns of those rows, so they hold nothing else.
  const indexes = await w.world.db.fresh<{ name: string; expression: string | null }>(`SELECT i.indexrelid::regclass::text AS name, pg_get_expr(i.indexprs, i.indrelid) AS expression FROM pg_index i
    WHERE i.indrelid IN ('scriptum_comments'::regclass, 'scriptum_comment_decisions'::regclass, 'scriptum_comment_reports'::regclass, 'scriptum_comment_threads'::regclass, 'scriptum_contributors'::regclass)`)
  expect(indexes.length).toBeGreaterThan(15)
  expect(indexes.filter(index => index.expression !== null)).toEqual([])
  // 4. Nor do the files, once PostgreSQL rewrites the space of the old versions of the rows.
  await w.world.db.fresh("VACUUM FULL")
  await w.world.db.fresh("CHECKPOINT")
  const files = await w.world.db.fresh<{ name: string }>(`SELECT c.relname AS name FROM pg_class c WHERE c.relkind IN ('r', 'i', 't') AND (c.relname LIKE 'scriptum\\_%' OR c.oid IN (SELECT reltoastrelid FROM pg_class WHERE relname LIKE 'scriptum\\_%'))
    AND pg_relation_size(c.oid) > 0 AND EXISTS (SELECT 1 FROM unnest($1::text[]) s WHERE position(convert_to(s, 'UTF8') IN pg_read_binary_file(pg_relation_filepath(c.oid))) > 0)`, [personal])
  expect(files).toEqual([])
  // 5. A contributor keeps its public name, so nothing may tie it to the anonymous rows: neither a transaction nor an instant.
  const marks = await w.world.db.fresh<{ kind: string; at: string }>(`SELECT 'comment' AS kind, created_at::text AS at FROM scriptum_events WHERE organization_id = $1 AND data ->> 'removal' = 'erased'
    UNION ALL SELECT 'comment', author_erased_at::text FROM scriptum_comments WHERE organization_id = $1 AND author_erased_at IS NOT NULL`, [c.org.id])
  // No column of a contributor or of its bios says when it was unlinked: every instant there is older than the erasure.
  const [profile] = await w.world.db.fresh<{ latest: string }>(`SELECT greatest((SELECT max(created_at) FROM scriptum_contributors WHERE organization_id = $1), (SELECT max(updated_at) FROM scriptum_contributor_bios WHERE organization_id = $1))::text AS latest`, [c.org.id])
  expect(marks.length).toBeGreaterThan(2)
  expect(marks.every(mark => mark.at > profile!.latest)).toBe(true)
  const clocks = await w.world.db.fresh<{ name: string }>("SELECT attrelid::regclass || '.' || attname AS name FROM pg_attribute WHERE attrelid IN ('scriptum_contributors'::regclass, 'scriptum_contributor_bios'::regclass) AND atttypid = 'timestamptz'::regtype AND NOT attisdropped ORDER BY 1")
  expect(clocks.map(row => row.name)).toEqual(["scriptum_contributor_bios.updated_at", "scriptum_contributors.created_at"])
  const versions = async (table: string, where: string) => (await w.world.db.fresh<{ version: string }>(`SELECT xmin::text AS version FROM ${table} WHERE organization_id = $1 AND ${where}`, [c.org.id])).map(row => row.version)
  const anonymous = [...await versions("scriptum_comments", "author_erased_at IS NOT NULL"), ...await versions("scriptum_events", "data ->> 'removal' = 'erased'"), ...await versions("scriptum_comment_reports", "reporter_id IS NULL")]
  const named = await versions("scriptum_contributors", "version > 1")
  expect(named.length).toBeGreaterThan(1)
  expect(named.filter(version => anonymous.includes(version))).toEqual([])
  // 6. No answer, to anybody, and no cursor.
  const reader = c.person()
  const editorial = c.person(["contributor.read"])
  const page = unwrap(await one.listComments(reader, { postId: c.postId, language: "en", limit: 1 }))
  const answers = [
    page, unwrap(await one.listComments(reader, { postId: c.postId, language: "en" })), ...await Promise.all([s.approved, s.pending, s.withdrawn, s.redacted, s.others].map(async commentId => unwrap(await one.getCommentHistory(moderator, { commentId })))),
    ...await Promise.all((["pending", "approved", "rejected"] as const).map(async state => unwrap(await one.listModerationQueue(moderator, { language: "en", state })))),
    unwrap(await one.listContributors(editorial, { language: "en" })), await eventsOf(w, c.org.id), w.world.telemetry.filter(event => event.command === "eraseCommenter"),
    page.cursor ? opened(page.cursor) : null,
  ]
  for (const value of personal) expect(JSON.stringify(answers)).not.toContain(value)
  // 7. The old request is free: it neither finds the row again nor says that it existed.
  const again = unwrap(await one.createComment(leo, { postId: c.postId, language: "en", requestId: "SECRET-request-1", body: "New", displayName: "New" }))
  expect(again).toMatchObject({ created: true, state: "pending", removal: null })
})

it("M07: a moderator or an editor who is erased as a commenter stays, by opaque ID, only in the audit columns", async () => {
  const c = await community(w)
  const id = c.editor.actor.id
  w.world.policy.grant(c.org.id, `actor:${id}`, [...readerActions, "comment.moderate"], ["en"])
  const { commentId } = await c.comment(c.editor)
  const other = (await c.comment(c.person())).commentId
  unwrap(await one.moderateComment(c.editor, { commentId: other, expectedState: "pending", decision: "approve" }))
  unwrap(await one.createContributor(c.editor, { name: "Ana", slug: "ana" }))
  await drain(c, id)
  expect((await rowOf(w, commentId)).author_id).toBeNull()
  expect(await traces([id])).toEqual([
    "scriptum_comment_decisions.actor_id", "scriptum_posts.created_by", "scriptum_publication_history.actor_id", "scriptum_revisions.author_id", "scriptum_transitions.actor_id",
  ])
})

it("M07: one budget covers comments, reports and contributors, in that order, down to one row per call", async () => {
  const c = await community(w)
  const leo = c.person([...readerActions, "contributor.manage"], ["en", "pt-BR", "es", "*"])
  const mine = [(await c.comment(leo)).commentId, (await c.comment(leo)).commentId]
  for (let n = 0; n < 2; n++) unwrap(await one.reportComment(leo, { commentId: await c.approved(), reason: "spam" }))
  for (let n = 0; n < 2; n++) unwrap(await one.createContributor(leo, { name: "N", slug: `n-${n}` }))
  const calls = await drain(c, leo.actor.id, 1)
  expect(calls.map(({ comments, reports, remaining }) => [comments, reports, remaining])).toEqual([[1, 0, 5], [1, 0, 4], [0, 1, 3], [0, 1, 2], [0, 0, 1], [0, 0, 0]])
  const removed = (await eventsOf(w, c.org.id, "comment.removed")).map(event => event.data.commentId)
  expect(removed).toEqual([...mine].sort())
  expect(await eventsOf(w, c.org.id, "contributor.updated")).toEqual([])
})

it("M07: a large history drains in batches, without repeating or skipping", async () => {
  const c = await community(w)
  const actor = `bulk-${randomUUID()}`
  const others = await c.approved()
  await w.world.db.fresh(`SET session_replication_role = replica;
    INSERT INTO scriptum_comments (organization_id, id, post_id, language, author_id, request_id, request_hash, display_name, body, state, on_revision_id)
      SELECT '${c.org.id}', gen_random_uuid(), '${c.postId}', 'en', '${actor}', i::text, 'h', 'n', 'b', 'pending', '${c.revisions.en}' FROM generate_series(1, 230) i;
    INSERT INTO scriptum_comment_reports (organization_id, id, comment_id, reporter_id, reason) SELECT '${c.org.id}', gen_random_uuid(), id, '${actor}', 'spam' FROM scriptum_comments WHERE author_id = '${actor}' LIMIT 120;
    INSERT INTO scriptum_comment_reports (organization_id, id, comment_id, reporter_id, reason) VALUES ('${c.org.id}', gen_random_uuid(), '${others}', '${actor}', 'spam');
    INSERT INTO scriptum_contributors (organization_id, id, name, slug, state, created_by) SELECT '${c.org.id}', gen_random_uuid(), 'n', 's' || i, 'active', '${actor}' FROM generate_series(1, 5) i;`)
  const calls = await drain(c, actor)
  expect(calls.map(({ comments, reports, remaining }) => [comments, reports, remaining])).toEqual([[100, 0, 256], [100, 0, 156], [30, 70, 56], [0, 51, 5], [0, 0, 0]])
  expect(await w.world.db.fresh("SELECT count(*)::int AS n, count(author_id)::int AS named FROM scriptum_comments WHERE organization_id = $1 AND removal = 'erased'", [c.org.id])).toEqual([{ n: 230, named: 0 }])
})

it("M07: the limit follows the batch in force; settings that fail or are wrong never stop an erasure", async () => {
  const small = await createCommunityWorld({ instances: 1, extra: { limits: { eraseBatch: 50 }, community: { enabled: true } } })
  try {
    const [service] = small.services as [Service]
    const seed = async () => {
      const c = await community(small)
      const actorId = `bulk-${randomUUID()}`
      await small.world.db.fresh(`SET session_replication_role = replica; INSERT INTO scriptum_comments (organization_id, id, post_id, language, author_id, request_id, request_hash, display_name, body, state, on_revision_id)
        SELECT '${c.org.id}', gen_random_uuid(), '${c.postId}', 'en', '${actorId}', i::text, 'h', 'n', 'b', 'pending', '${c.revisions.en}' FROM generate_series(1, 60) i`)
      return { organizationId: c.org.id, actorId }
    }
    const answering = await seed()
    small.settings.set(answering.organizationId, { limits: { eraseBatch: 20 } })
    expect(paths(await service.eraseCommenter({ ...answering, limit: 30 }))).toEqual(["limit"])
    expect(unwrap(await service.eraseCommenter(answering))).toMatchObject({ comments: 20, remaining: 40 })
    for (const broken of [() => { throw new Error("down") }, { limits: { eraseBatch: 0 } }, { creditRoles: [], limits: { eraseBatch: 20 } }, { limits: { eraseBatch: 51 } }]) {
      const target = await seed()
      small.settings.set(target.organizationId, broken as never)
      small.world.telemetry.length = 0
      expect(unwrap(await service.eraseCommenter({ ...target, limit: 30 }))).toMatchObject({ comments: 30, remaining: 30 })
      expect(unwrap(await service.eraseCommenter(target))).toEqual({ comments: 30, reports: 0, remaining: 0 })
      expect(small.world.telemetry.map(event => [event.command, event.outcome])).toEqual([["eraseCommenter", "ok"], ["eraseCommenter", "ok"]])
      const asked = small.asked.length
      for (const limit of [51, 0, 1.5]) expect(paths(await service.eraseCommenter({ ...target, limit }))).toEqual(["limit"])
      expect(small.asked).toHaveLength(asked)
    }
  } finally { await small.close() }
})

const writes = {
  createComment: (c: Community, by: Context, _: string, service: Service) => service.createComment(by, { postId: c.postId, language: "en", requestId: "late", body: "Late", displayName: "Leo" }),
  reportComment: (_: Community, by: Context, commentId: string, service: Service) => service.reportComment(by, { commentId, reason: "spam" }),
}
it.each(Object.keys(writes) as (keyof typeof writes)[])("M07: %s in flight is waited for and erased; one that waited behind the erasure asks the policy again", async name => {
  for (const first of ["write", "erasure"] as const) {
    const c = await community(w)
    const others = await c.approved()
    const leo = c.person()
    await c.comment(leo)
    const paused = first === "write" ? hold(w, name === "createComment" ? "insertComment" : "insertReport", 0) : hold(w, "eraseCommenterComments", 1)
    if (first === "write") {
      const writing = writes[name](c, leo, others, one)
      await paused.arrived
      const erasing = erase(c, leo.actor.id, undefined, two)
      await untilBlocked(w)
      paused.release()
      expect((await writing).ok).toBe(true)
      expect(unwrap(await erasing)).toMatchObject(name === "createComment" ? { comments: 2, remaining: 0 } : { comments: 1, reports: 1, remaining: 0 })
    } else {
      // The write passed the policy, and then the host stopped the person and began the erasure.
      const deciding = hold(w, "lockCommenter", 0, args => args[2] === "shared")
      const writing = writes[name](c, leo, others, one)
      await deciding.arrived
      await w.world.policy.revoke(c.org.id, `actor:${leo.actor.id}`, readerActions, ["en"])
      const erasing = erase(c, leo.actor.id, undefined, two)
      await paused.arrived
      deciding.release()
      await untilBlocked(w)
      paused.release()
      unwrap(await erasing)
      expect(code(await writing)).toBe("access_denied")
    }
    expect(await traces([leo.actor.id])).toEqual([])
  }
})

it("M07: a withdrawal and the erasure of its author have one order, and a former author is refused like anybody else", async () => {
  for (const first of ["withdrawal", "erasure"] as const) {
    const c = await community(w)
    const leo = c.person()
    const { commentId } = await c.comment(leo)
    if (first === "withdrawal") {
      const paused = hold(w, "removeComment", 0)
      const withdrawing = one.withdrawComment(leo, { commentId, confirm: true })
      await paused.arrived
      const erasing = erase(c, leo.actor.id, undefined, two)
      await untilBlocked(w)
      paused.release()
      expect((await withdrawing).ok).toBe(true)
      expect(unwrap(await erasing)).toMatchObject({ comments: 1, remaining: 0 })
      expect((await rowOf(w, commentId)).removal).toBe("withdrawn")
    } else {
      const deciding = hold(w, "lockCommenter", 0, args => args[2] === "shared")
      const withdrawing = one.withdrawComment(leo, { commentId, confirm: true })
      await deciding.arrived
      unwrap(await erase(c, leo.actor.id, undefined, two))
      deciding.release()
      const stranger = refusal(await one.withdrawComment(c.person(), { commentId, confirm: true }))
      expect(refusal(await withdrawing)).toEqual(stranger)
      expect(stranger.code).toBe("access_denied")
      expect((await rowOf(w, commentId)).removal).toBe("erased")
    }
    expect((await eventsOf(w, c.org.id, "comment.removed"))).toHaveLength(1)
  }
})

it("M07: after the erasure a blocked person is refused, and one that the policy allows again starts from nothing", async () => {
  const c = await community(w)
  const leo = c.person()
  const sent = { postId: c.postId, language: "en", requestId: "r", body: "Hi", displayName: "Leo" }
  const old = unwrap(await one.createComment(leo, sent))
  await w.world.policy.revoke(c.org.id, `actor:${leo.actor.id}`, ["comment.create"], ["en"])
  await drain(c, leo.actor.id)
  expect(code(await one.createComment(leo, sent))).toBe("access_denied")
  w.world.policy.grant(c.org.id, `actor:${leo.actor.id}`, ["comment.create"], ["en"])
  const fresh = unwrap(await one.createComment(leo, sent))
  expect(fresh.created).toBe(true)
  expect(fresh.commentId).not.toBe(old.commentId)
  // A link made by an administrator afterwards is a new operation of the host.
  unwrap(await one.createContributor(c.editor, { name: "Leo", slug: "leo", actorId: leo.actor.id }))
})

it.each([1, 100])("D-055: from the first call with batches of %i, no event, audit row, telemetry or answer names the contributor", async limit => {
  const { c, leo, contributors } = await scenario()
  const people = Object.values(contributors)
  const everywhere = async () => {
    const tables = await w.world.db.fresh<{ name: string }>("SELECT relname AS name FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND relname LIKE 'scriptum%'")
    return Object.fromEntries(await Promise.all(tables.map(async ({ name }) => [name, (await w.world.db.fresh<{ n: number }>(`SELECT count(*)::int AS n FROM ${name} t WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) s WHERE position(s IN t::text) > 0)`, [people]))[0]!.n])))
  }
  const rows = await everywhere()
  const events = (await eventsOf(w, c.org.id)).length
  w.world.telemetry.length = 0
  const answers = await drain(c, leo.actor.id, limit)
  expect(answers).toHaveLength(limit === 1 ? 7 : 2)

  const written = (await eventsOf(w, c.org.id)).slice(events)
  expect(written.map(event => event.type)).toEqual(["comment.removed", "comment.removed"])
  expect(w.world.telemetry.map(event => event.command)).toEqual(answers.map(() => "eraseCommenter"))
  for (const id of people) expect(JSON.stringify([written, w.world.telemetry, answers])).not.toContain(id)
  // Every table names them in as many rows as before: nothing was added anywhere.
  expect(await everywhere()).toEqual(rows)

  // The link is gone all the same, and a form that was open cannot bring it back.
  expect(await w.world.db.fresh("SELECT version FROM scriptum_contributors WHERE id = ANY($1) AND actor_id IS NULL ORDER BY version", [[contributors.linked, contributors.created]])).toEqual([{ version: 2 }, { version: 2 }])
  expect(code(await one.updateContributor(c.editor, { contributorId: contributors.linked, expectedVersion: 1, actorId: leo.actor.id }))).toBe("conflict")
})

it("D-055: a cursor of my comments kept somewhere does not tell whose they were, and nobody else can use it", async () => {
  const c = await community(w)
  const [leo, bia] = [c.person(), c.person()]
  for (const person of [leo, leo, bia, bia]) await c.comment(person)
  const page = async (by: Context, cursor?: string | null) => one.listMyComments(by, { limit: 1, ...(cursor === undefined ? {} : { cursor }) })
  const [mine, theirs] = [unwrap(await page(leo)).cursor!, unwrap(await page(bia)).cursor!]
  // Same listing, two people: only the position differs, so nothing in it can be checked against a person.
  const { i: mineId, t: _t, ...bound } = opened(mine)
  const { i: _i, t: _u, ...other } = opened(theirs)
  expect(bound).toEqual(other)
  expect(paths(await page(bia, mine))).toEqual(["cursor"])
  expect(unwrap(await page(leo, mine)).items).toHaveLength(1)
  await drain(c, leo.actor.id)
  expect(paths(await page(leo, mine))).toEqual(["cursor"])
  expect((await rowOf(w, mineId as string)).author_id).toBeNull()
})

it("D-055: VACUUM (ANALYZE) after the erasure clears the values that the statistics of PostgreSQL copied", async () => {
  const { c, leo, d1, d2 } = await scenario()
  const tables = ["scriptum_comments", "scriptum_comment_decisions", "scriptum_comment_reports", "scriptum_contributors"]
  // The same person many times over, so that the statistics certainly keep the values.
  await w.world.db.fresh(`SET session_replication_role = replica; INSERT INTO scriptum_comments (organization_id, id, post_id, language, author_id, request_id, request_hash, display_name, body, state, on_revision_id)
    SELECT '${c.org.id}', gen_random_uuid(), '${c.postId}', 'en', '${leo.actor.id}', 'SECRET-stat-' || i, 'h', 'SECRET-stat-name', 'SECRET-stat-body', 'pending', '${c.revisions.en}' FROM generate_series(1, 200) i`)
  const found = async () => (await w.world.db.fresh<{ name: string }>(`SELECT DISTINCT tablename || '.' || attname AS name FROM pg_stats
    WHERE tablename = ANY($1) AND EXISTS (SELECT 1 FROM unnest($2::text[]) s WHERE position(s IN concat(most_common_vals::text, histogram_bounds::text)) > 0) ORDER BY 1`, [tables, [leo.actor.id, "SECRET-stat"]])).map(row => row.name)
  await w.world.db.fresh(`ANALYZE ${tables.join(", ")}`)
  expect(await found()).toEqual(expect.arrayContaining(["scriptum_comments.author_id", "scriptum_comments.body", "scriptum_comments.display_name"]))
  for (const { actor } of [leo, d1, d2]) await drain(c, actor.id)
  expect((await found()).length).toBeGreaterThan(0) // the erasure alone is not enough
  await w.world.db.fresh(`VACUUM (ANALYZE) ${tables.join(", ")}`)
  expect(await found()).toEqual([])
})
