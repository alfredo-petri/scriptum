import { appendFileSync } from "node:fs"
import { afterAll, beforeAll, expect, it } from "vitest"
import type { CommunityStoreTransaction } from "../src/index.ts"
import { createPostgresStore, migrate } from "../src/postgres/index.ts"
import { createTestDatabase, type TestDatabase } from "./support/database.ts"

/**
 * Plans of the community reads over large tables, taken from the statements that the adapter really sends. Set
 * SCRIPTUM_PLANS_FILE to append the numbers of each read to a file.
 */
interface Node {
  "Node Type": string; "Relation Name"?: string; "Index Name"?: string; "Actual Rows": number; "Actual Loops": number
  "Shared Hit Blocks": number; "Shared Read Blocks": number; "Rows Removed by Filter"?: number; Plans?: Node[]
}
const flat = (node: Node): Node[] => [node, ...(node.Plans ?? []).flatMap(flat)]

let db: TestDatabase
let transaction: <T>(work: (tx: CommunityStoreTransaction) => Promise<T>) => Promise<T>
const sent: { text: string; values: unknown[] }[] = []
const uuid = (prefix: string, n: number) => `${prefix}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const SCALE = { posts: 12_000, contributors: 2_000, comments: 60_000, reports: 3_000 }

beforeAll(async () => {
  db = await createTestDatabase()
  await migrate(db.pool())
  const pool = db.pool()
  pool.on("connect", client => {
    const query = client.query.bind(client) as (...args: unknown[]) => unknown
    client.query = ((config: unknown, values?: unknown[], ...rest: unknown[]) => {
      if (typeof config === "object" && config !== null && "text" in config) sent.push({ text: String(config.text), values: values ?? (config as { values?: unknown[] }).values ?? [] })
      return query(config, values, ...rest)
    }) as typeof client.query
  })
  transaction = createPostgresStore({ pool }).transaction
  await db.fresh(`
    SET session_replication_role = replica;
    INSERT INTO scriptum_posts SELECT 'o', ('a0000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'a' FROM generate_series(1, ${SCALE.posts}) i;
    INSERT INTO scriptum_revisions (organization_id, id, post_id, language, state, author_id, title, slug, excerpt, metadata, document)
      SELECT 'o', gen_random_uuid(), p.id, 'en', CASE r WHEN 4 THEN 'published' ELSE 'draft' END, 'a', 'T', 't', '', '{}', '{}' FROM scriptum_posts p, generate_series(1, 4) r;
    INSERT INTO scriptum_publications (organization_id, post_id, language, revision_id, slug, first_published_at)
      SELECT 'o', post_id, 'en', id, post_id::text, now() - random() * interval '900 days' FROM scriptum_revisions WHERE state = 'published';
    INSERT INTO scriptum_contributors (organization_id, id, name, slug, state, created_at)
      SELECT 'o', ('c0000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'n', 'c' || i, 'active', now() + i * interval '1 microsecond' FROM generate_series(1, ${SCALE.contributors}) i;
    INSERT INTO scriptum_contributor_bios SELECT 'o', id, 'en', 'Bio' FROM scriptum_contributors;
    -- Contributor 1 is in 2,000 publications and their drafts; the others share the rest.
    INSERT INTO scriptum_revision_credits (organization_id, revision_id, post_id, language, contributor_id, role, ordinal) SELECT 'o', id, post_id, language, '${uuid("c", 1)}', 'author', 0 FROM scriptum_revisions WHERE post_id <= '${uuid("a", 2_000)}';
    INSERT INTO scriptum_revision_credits (organization_id, revision_id, post_id, language, contributor_id, role, ordinal) SELECT 'o', r.id, r.post_id, r.language, ('c0000000-0000-4000-8000-' || lpad((2 + right(r.post_id::text, 6)::int % (${SCALE.contributors} - 1))::text, 12, '0'))::uuid, 'editor', 1 FROM scriptum_revisions r;
    -- One more contributor, in three publications spread over the ${SCALE.posts} of the language.
    INSERT INTO scriptum_contributors (organization_id, id, name, slug, state, created_at) VALUES ('o', '${uuid("c", 9_999)}', 'n', 'rare', 'active', now() + interval '1 day');
    INSERT INTO scriptum_revision_credits (organization_id, revision_id, post_id, language, contributor_id, role, ordinal)
      SELECT 'o', id, post_id, language, '${uuid("c", 9_999)}', 'author', 2 FROM scriptum_revisions WHERE state = 'published' AND post_id IN ('${uuid("a", 3_000)}', '${uuid("a", 7_000)}', '${uuid("a", 11_000)}');
    -- One crowded post; one comment in ten was removed, and only some of the removed ones keep a reply.
    INSERT INTO scriptum_comments (organization_id, id, post_id, language, author_id, request_id, request_hash, display_name, body, state, on_revision_id, created_at, first_approved_at, removal, removed_at)
      SELECT 'o', ('d0000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, '${uuid("a", 1)}', 'en', 'u' || i % 500, i::text, CASE WHEN i % 10 > 0 THEN 'h' END, CASE WHEN i % 10 > 0 THEN 'n' END,
        CASE WHEN i % 10 > 0 THEN repeat('b', 200) END, CASE WHEN i % 3 = 0 THEN 'pending' ELSE 'approved' END, gen_random_uuid(), now() + i * interval '1 microsecond',
        CASE WHEN i % 3 > 0 THEN now() + i * interval '1 microsecond' END, CASE WHEN i % 10 = 0 THEN 'withdrawn' END, CASE WHEN i % 10 = 0 THEN now() END FROM generate_series(1, ${SCALE.comments}) i;
    INSERT INTO scriptum_comments (organization_id, id, post_id, language, parent_id, author_id, request_id, request_hash, display_name, body, state, on_revision_id, created_at, first_approved_at)
      SELECT 'o', gen_random_uuid(), post_id, 'en', id, 'r', id::text, 'h', 'n', 'reply', 'approved', gen_random_uuid(), created_at + interval '1 hour', created_at + interval '1 hour'
      FROM scriptum_comments WHERE removal IS NOT NULL AND state = 'approved' AND right(id::text, 3)::int % 40 = 0;
    -- A quiet post: its few pending comments are spread over the queue of the language.
    INSERT INTO scriptum_comments (organization_id, id, post_id, language, author_id, request_id, request_hash, display_name, body, state, on_revision_id, created_at)
      SELECT 'o', gen_random_uuid(), '${uuid("a", 2)}', 'en', 'q', i::text, 'h', 'n', 'b', 'pending', gen_random_uuid(), now() + i * interval '2 milliseconds' FROM generate_series(1, 30) i;
    INSERT INTO scriptum_comment_reports SELECT 'o', gen_random_uuid(), ('d0000000-0000-4000-8000-' || lpad((${SCALE.comments} - i * 3 / 2 * 2)::text, 12, '0'))::uuid, 'r' || i, 'spam', now() FROM generate_series(1, ${SCALE.reports}) i;`)
  await db.fresh("VACUUM ANALYZE")
}, 120_000)
afterAll(async () => { await db?.drop() })

/** Plan of the last statement of a read, run again with its own parameters. */
async function plan(label: string, read: (tx: CommunityStoreTransaction) => Promise<unknown[]>, statement = /scriptum_/) {
  sent.length = 0
  const rows = await transaction(read)
  const { text, values } = sent.filter(({ text }) => statement.test(text)).at(-1)!
  const [explained] = await db.fresh<{ "QUERY PLAN": { Plan: Node; "Execution Time": number }[] }>(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, values)
  const { Plan: root, "Execution Time": ms } = explained!["QUERY PLAN"][0]!
  const nodes = flat(root)
  const buffers = root["Shared Hit Blocks"] + root["Shared Read Blocks"]
  const indexes = [...new Set(nodes.flatMap(node => node["Index Name"] ?? []))].sort()
  if (process.env.SCRIPTUM_PLANS_FILE) appendFileSync(process.env.SCRIPTUM_PLANS_FILE, `${label}: ${rows.length} rows, ${buffers} buffers, ${ms.toFixed(1)} ms, ${indexes.join(" ")}\n`)
  return { rows, nodes, buffers, indexes, sequential: nodes.filter(node => node["Node Type"] === "Seq Scan").map(node => node["Relation Name"]), sorts: nodes.filter(node => /Sort/.test(node["Node Type"])).length }
}
/** Reads of a comment keyset at the start and near its end cost the same, whatever is before them. */
function steady(first: { buffers: number }, deep: { buffers: number }) {
  expect(deep.buffers).toBeLessThanOrEqual(first.buffers * 2)
}
const key = async (id: string, column: string, table = "scriptum_comments") =>
  (await db.fresh<{ key: string }>(`SELECT to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS key FROM ${table} WHERE id = $1`, [id]))[0]!.key

it("M12: the editorial listing of contributors reads its index, at the start and in the end", async () => {
  const read = (after: { createdAtKey: string; contributorId: string; postId: null } | null) => (tx: CommunityStoreTransaction) => tx.listContributors("o", { scope: "editorial", language: "en", after, limit: 20 })
  const first = await plan("contributors, editorial, first page", read(null))
  const at = uuid("c", SCALE.contributors - 100)
  const deep = await plan("contributors, editorial, deep page", read({ createdAtKey: await key(at, "created_at", "scriptum_contributors"), contributorId: at, postId: null }))
  for (const page of [first, deep]) {
    expect(page.rows).toHaveLength(20)
    expect(page.indexes).toContain("scriptum_contributors_listing")
    expect(page.sorts).toBe(0)
  }
  steady(first, deep)
})

it("M12: the public listing of contributors reaches publications only by their key, from the credits of each contributor", async () => {
  const read = (after: { createdAtKey: string; contributorId: string; postId: string | null } | null) => (tx: CommunityStoreTransaction) => tx.listContributors("o", { scope: "public", language: "en", after, limit: 20 })
  const heavy = await plan("contributors, public, first page (one in 2,000 publications)", read(null))
  const resumed = await plan("contributors, public, inside the heavy contributor", read({ createdAtKey: await key(uuid("c", 1), "created_at", "scriptum_contributors"), contributorId: uuid("c", 1), postId: uuid("a", 1_000) }))
  const at = uuid("c", SCALE.contributors - 100)
  const deep = await plan("contributors, public, deep page", read({ createdAtKey: await key(at, "created_at", "scriptum_contributors"), contributorId: at, postId: null }))
  for (const page of [heavy, resumed, deep]) {
    expect(page.rows).toHaveLength(20)
    expect(page.sequential).toEqual([])
    const publications = page.nodes.filter(node => node["Relation Name"] === "scriptum_publications")
    expect(publications.map(node => node["Index Name"])).toEqual(["scriptum_publications_pkey"])
    expect(page.indexes).toEqual(expect.arrayContaining(["scriptum_contributors_listing", "scriptum_revision_credits_by_contributor"]))
    // The credits already name the post: a contributor stops at its eleventh publication, however many it has.
    expect(page.nodes.filter(node => node["Relation Name"] === "scriptum_revisions")).toEqual([])
    expect(publications[0]!["Actual Loops"]).toBeLessThanOrEqual(20 * 11 * 4)
    expect(page.buffers).toBeLessThan(1_000)
  }
  expect((heavy.rows[0] as { postIds: string[]; hasMorePosts: boolean })).toMatchObject({ hasMorePosts: true, postIds: { length: 10 } })
  expect((resumed.rows[0] as { postIds: string[] }).postIds[0]).toBe(uuid("a", 1_001))
  expect(heavy.buffers).toBeLessThan(deep.buffers * 1.5)
})

it("M12: the publications of a contributor cost what its credits cost, not what the language has", async () => {
  const read = (contributorId: string, after: { listingKey: string; postId: string } | null = null) => (tx: CommunityStoreTransaction) => tx.listPublicationsByContributor("o", { language: "en", contributorId, after, limit: 21 })
  const rare = await plan("published by a contributor in 3 of 12,000", read(uuid("c", 9_999)))
  const usual = await plan("published by a contributor in 6 of 12,000", read(uuid("c", 9)))
  const heavy = await plan("published by a contributor in 2,000 of 12,000", read(uuid("c", 1)))
  expect(rare.rows).toHaveLength(3)
  expect(heavy.rows).toHaveLength(21)
  for (const page of [rare, usual, heavy]) {
    expect(page.sequential).toEqual([])
    expect(page.indexes).toEqual(expect.arrayContaining(["scriptum_revision_credits_by_contributor", "scriptum_publications_pkey"]))
    expect(page.indexes).not.toContain("scriptum_publications_listing")
  }
  // One probe per credited post, whatever its drafts and whatever the language holds.
  expect(rare.buffers).toBeLessThan(30)
  expect(usual.buffers).toBeLessThan(60)
  expect(heavy.buffers).toBeLessThan(2_000 * 5)
})

it("M12: the public comments of a crowded discussion read one index, markers included, and a deep page costs as the first", async () => {
  const read = (after: { firstApprovedAtKey: string; commentId: string } | null, rejectedParentReplies: "hidden" | "visibleWithoutParent" = "hidden") => (tx: CommunityStoreTransaction) =>
    tx.listPublicComments("o", { postId: uuid("a", 1), language: "en", rejectedParentReplies, after, limit: 51 })
  const first = await plan("comments, public, first page", read(null))
  const at = uuid("d", SCALE.comments - 5_000)
  const after = { firstApprovedAtKey: await key(at, "coalesce(first_approved_at, created_at)"), commentId: at }
  const deep = await plan("comments, public, deep page", read(after))
  const without = await plan("comments, public, deep page, visibleWithoutParent", read(after, "visibleWithoutParent"))
  for (const page of [first, deep, without]) {
    expect(page.rows).toHaveLength(51)
    expect(page.indexes).toContain("scriptum_comments_public")
    expect(page.sequential).toEqual([])
    expect(page.sorts).toBe(0)
  }
  steady(first, deep)
  steady(first, without)
  expect((first.rows as { removal: string | null }[]).some(row => row.removal !== null)).toBe(true)
})

it("M12: the moderation queue reads the index of its filter; `reported` may read more of it", async () => {
  const at = uuid("d", SCALE.comments - 9_000)
  const after = { createdAtKey: await key(at, "created_at"), commentId: at }
  // The planner may read either index for a post that fills the queue; for a quiet one only its own index is bounded.
  for (const postId of [undefined, uuid("a", 1)]) {
    const read = (from: typeof after | null) => (tx: CommunityStoreTransaction) => tx.listModerationQueue("o", { language: "en", state: "pending", ...(postId ? { postId } : {}), after: from, limit: 21 })
    const first = await plan(`queue${postId ? " of a post" : ""}, first page`, read(null))
    const deep = await plan(`queue${postId ? " of a post" : ""}, deep page`, read(after))
    for (const page of [first, deep]) {
      expect(page.rows).toHaveLength(21)
      expect(page.indexes.some(name => name === "scriptum_comments_queue" || (postId !== undefined && name === "scriptum_comments_post_queue"))).toBe(true)
      expect(page.sequential).toEqual([])
      expect(page.sorts).toBe(0)
    }
    steady(first, deep)
  }
  const quiet = await plan("queue of a quiet post", tx => tx.listModerationQueue("o", { language: "en", state: "pending", postId: uuid("a", 2), after: null, limit: 21 }))
  expect(quiet.rows).toHaveLength(21)
  expect(quiet.indexes).toContain("scriptum_comments_post_queue")
  expect(quiet.indexes).not.toContain("scriptum_comments_queue")
  expect(quiet.sorts).toBe(0)
  expect(quiet.buffers).toBeLessThan(150)
  // Reports are at the end of this queue: the filter is resolved in the database, but it examines what is before them.
  const reported = await plan("queue, reported, reports at the end", tx => tx.listModerationQueue("o", { language: "en", state: "pending", reported: true, after: null, limit: 21 }))
  expect(reported.rows).toHaveLength(21)
  expect(reported.sequential.filter(name => name === "scriptum_comments")).toEqual([])
})

it("M12: the comments of an author, the pending ones and the requests are found by their own indexes", async () => {
  const mine = await plan("my comments", tx => tx.listMyComments("o", { authorId: "u7", languages: ["en"], after: null, limit: 21 }))
  expect(mine.indexes).toContain("scriptum_comments_by_author")
  expect(mine.sorts).toBe(0)
  expect((await plan("pending of an author", async tx => [await tx.countPendingComments("o", "u7")])).indexes).toEqual(["scriptum_comments_author_pending"])
  expect((await plan("request of an author", async tx => [await tx.findCommentByRequest("o", "u7", "7")])).indexes).toEqual(["scriptum_comments_request_key"])
})

it("M12: an erasure and the events of a contributor find their rows by index", async () => {
  const pages = await plan("pages of the heavy contributor", tx => tx.listContributorPublishedPostIds("o", uuid("c", 1), null))
  expect(pages.rows).toHaveLength(2_000)
  expect(pages.nodes.filter(node => node["Relation Name"] === "scriptum_publications").map(node => node["Index Name"])).toEqual(["scriptum_publications_pkey"])
  const few = await plan("pages of another contributor", tx => tx.listContributorPublishedPostIds("o", uuid("c", 9), null))
  const remaining = await plan("erasure, rows left", async tx => [await tx.countEraseCommenterRemaining("o", "u7")])
  const comments = await plan("erasure, comments", async tx => { await tx.eraseCommenterComments("o", "u7", 100); return [] }, /UPDATE scriptum_comments /)
  const reports = await plan("erasure, reports", async tx => { await tx.eraseCommenterReports("o", "r7", 100); return [] })
  const contributors = await plan("erasure, contributors", async tx => { await tx.eraseCommenterContributors("o", "u7", 100); return [] })
  for (const { sequential } of [few, remaining, comments, reports, contributors]) expect(sequential).toEqual([])
  expect(comments.nodes.length).toBeGreaterThan(0)
  expect(remaining.indexes.length).toBeGreaterThanOrEqual(3)
})
