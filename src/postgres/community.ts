import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm"
import type { CommunityStoreTransaction, CommentRecord, ContributorRecord, ReportReason } from "../core/community/types.ts"
import type { StoreTransaction } from "../core/store.ts"
import { canonical } from "../core/validation.ts"
import { commentDecisions, commentReports, comments, commentThreads, contributorBios, contributors, eventPositions, publications, revisionCredits } from "./schema.ts"
import { isUniqueViolation, type Transaction } from "./transaction.ts"

type Community = Omit<CommunityStoreTransaction, keyof StoreTransaction>

/** Exact instant in microseconds: JavaScript dates would truncate it and break a keyset. */
const exact = (column: unknown) => sql<string>`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
const REASONS: ReportReason[] = ["spam", "abuse", "off_topic", "personal_data", "legal", "other"]
/** Candidate posts per contributor in one read of the public listing. */
const CANDIDATE_POSTS = 10

const toContributor = (row: typeof contributors.$inferSelect): ContributorRecord => ({
  contributorId: row.id, name: row.name, slug: row.slug, actorId: row.actorId, avatarMediaKey: row.avatarMediaKey,
  state: row.state, version: row.version, createdBy: row.createdBy, createdAt: row.createdAt,
})
const commentColumns = { row: comments, createdAtKey: exact(comments.createdAt), firstApprovedAtKey: exact(comments.firstApprovedAt) as SQL<string | null> }
/** Column of the comment of an outer query. Drizzle drops the table name inside a select list, where a subquery would take it for its own column. */
const outer = (column: "organization_id" | "id" | "parent_id") => sql.raw(`scriptum_comments.${column}`)
const toComment = ({ row, createdAtKey, firstApprovedAtKey }: { row: typeof comments.$inferSelect; createdAtKey: string; firstApprovedAtKey: string | null }): CommentRecord => ({
  commentId: row.id, postId: row.postId, language: row.language, parentId: row.parentId, authorId: row.authorId, authorErasedAt: row.authorErasedAt,
  requestId: row.requestId, requestHash: row.requestHash, displayName: row.displayName, body: row.body, state: row.state, onRevisionId: row.onRevisionId,
  createdAt: row.createdAt, createdAtKey, firstApprovedAt: row.firstApprovedAt, firstApprovedAtKey, removal: row.removal, removedAt: row.removedAt,
})

export function communityPrimitives(tx: Transaction): Community {
  const contributorIs = (organizationId: string, contributorId: string) => and(eq(contributors.organizationId, organizationId), eq(contributors.id, contributorId))
  const commentIs = (organizationId: string, commentId: string) => and(eq(comments.organizationId, organizationId), eq(comments.id, commentId))
  const threadIs = (organizationId: string, postId: string, language: string) =>
    and(eq(commentThreads.organizationId, organizationId), eq(commentThreads.postId, postId), eq(commentThreads.language, language))
  const bioIs = (organizationId: string, contributorId: string, language: string) =>
    and(eq(contributorBios.organizationId, organizationId), eq(contributorBios.contributorId, contributorId), eq(contributorBios.language, language))
  const advisory = async (key: string[], mode: "shared" | "exclusive") => {
    const lock = mode === "shared" ? sql`pg_advisory_xact_lock_shared` : sql`pg_advisory_xact_lock`
    await tx.execute(sql`SELECT ${lock}(hashtextextended(${canonical(key)}, 0))`)
  }
  const oneContributor = async (where: SQL | undefined) => {
    const [row] = await tx.select().from(contributors).where(where)
    return row ? toContributor(row) : null
  }
  /**
   * Posts whose current publication in a language credits the contributor of the outer row. The route is fixed: from the
   * credits of that contributor to each publication by its key. OFFSET 0 keeps the planner from starting at publications.
   */
  const candidatePosts = (organizationId: string, language: string, condition: SQL) => sql`
    SELECT DISTINCT credited.post_id FROM (
      SELECT r.post_id, r.id FROM scriptum_revision_credits rc
      JOIN scriptum_revisions r ON r.organization_id = rc.organization_id AND r.id = rc.revision_id
      WHERE rc.organization_id = ${organizationId} AND rc.contributor_id = c.id AND r.language = ${language} AND ${condition} OFFSET 0
    ) credited
    WHERE EXISTS (SELECT 1 FROM scriptum_publications p WHERE p.organization_id = ${organizationId} AND p.post_id = credited.post_id
      AND p.language = ${language} AND p.revision_id = credited.id OFFSET 0)
    ORDER BY credited.post_id LIMIT ${CANDIDATE_POSTS + 1}`

  return {
    async insertContributor(organizationId, { contributorId, ...contributor }) {
      const rows = await tx.insert(contributors).values({ organizationId, id: contributorId, ...contributor }).onConflictDoNothing().returning({ id: contributors.id })
      return rows.length === 1
    },
    getContributor: (organizationId, contributorId) => oneContributor(contributorIs(organizationId, contributorId)),
    findContributorBySlug: (organizationId, slug) => oneContributor(and(eq(contributors.organizationId, organizationId), eq(contributors.slug, slug))),
    findContributorByActor: (organizationId, actorId) => oneContributor(and(eq(contributors.organizationId, organizationId), eq(contributors.actorId, actorId))),
    async getContributors(organizationId, contributorIds) {
      if (contributorIds.length === 0) return []
      return (await tx.select().from(contributors).where(and(eq(contributors.organizationId, organizationId), inArray(contributors.id, contributorIds)))).map(toContributor)
    },
    async updateContributor(organizationId, contributorId, expectedVersion, { name, slug, actorId, avatarMediaKey, state, createdBy }) {
      try {
        return await tx.transaction(async savepoint => (await savepoint.update(contributors)
          .set({ name, slug, actorId, avatarMediaKey, state, createdBy, version: sql`${contributors.version} + 1` })
          .where(and(contributorIs(organizationId, contributorId), eq(contributors.version, expectedVersion))).returning({ id: contributors.id })).length === 1)
      } catch (error) {
        if (isUniqueViolation(error, "scriptum_contributors_slug") || isUniqueViolation(error, "scriptum_contributors_actor")) return false
        throw error
      }
    },
    async getContributorBio(organizationId, contributorId, language) {
      const [row] = await tx.select({ bio: contributorBios.bio }).from(contributorBios).where(bioIs(organizationId, contributorId, language))
      return row?.bio ?? null
    },
    async setContributorBio(organizationId, contributorId, language, bio) {
      await tx.insert(contributorBios).values({ organizationId, contributorId, language, bio }).onConflictDoUpdate({
        target: [contributorBios.organizationId, contributorBios.contributorId, contributorBios.language], set: { bio, updatedAt: sql`clock_timestamp()` },
      })
    },
    async deleteContributorBio(organizationId, contributorId, language) {
      await tx.delete(contributorBios).where(bioIs(organizationId, contributorId, language))
    },
    async deleteContributorBios(organizationId, contributorId) {
      await tx.delete(contributorBios).where(and(eq(contributorBios.organizationId, organizationId), eq(contributorBios.contributorId, contributorId)))
    },
    async listContributors(organizationId, { scope, language, after, limit }) {
      const position = after ? sql`(${after.createdAtKey}::timestamptz, ${after.contributorId}::uuid)` : null
      const resumed = after?.postId != null
      const isPublic = scope === "public"
      const { rows } = await tx.execute<{
        id: string; name: string; slug: string; actor_id: string | null; avatar_media_key: string | null; state: "active" | "archived"
        version: number; created_by: string | null; created_key: string; bio: string | null; post_ids: string[] | null
      }>(sql`
        SELECT c.id, c.name, c.slug, c.actor_id, c.avatar_media_key, c.state, c.version, c.created_by, ${exact(sql`c.created_at`)} AS created_key, b.bio,
          ${isPublic ? sql`k.post_ids` : sql`NULL::text[]`} AS post_ids
        FROM scriptum_contributors c
        ${isPublic ? sql`CROSS JOIN LATERAL (SELECT array_agg(post_id::text ORDER BY post_id) AS post_ids FROM (
          ${candidatePosts(organizationId, language, resumed ? sql`(c.id <> ${after!.contributorId}::uuid OR r.post_id > ${after!.postId}::uuid)` : sql`true`)}) posts) k` : sql``}
        LEFT JOIN scriptum_contributor_bios b ON b.organization_id = c.organization_id AND b.contributor_id = c.id AND b.language = ${language}
        WHERE c.organization_id = ${organizationId} AND c.state <> 'erased'
          ${position ? (resumed ? sql`AND (c.created_at, c.id) >= ${position}` : sql`AND (c.created_at, c.id) > ${position}`) : sql``}
          ${isPublic ? sql`AND k.post_ids IS NOT NULL` : sql``}
        ORDER BY c.created_at, c.id LIMIT ${limit}`)
      return rows.map(row => ({
        contributorId: row.id, name: row.name, slug: row.slug, actorId: row.actor_id, avatarMediaKey: row.avatar_media_key, state: row.state,
        version: row.version, createdBy: row.created_by, createdAt: new Date(row.created_key), createdAtKey: row.created_key, bio: row.bio,
        postIds: (row.post_ids ?? []).slice(0, CANDIDATE_POSTS), hasMorePosts: (row.post_ids ?? []).length > CANDIDATE_POSTS,
      }))
    },
    async listContributorPublishedPostIds(organizationId, contributorId, language, limit) {
      const { rows } = await tx.execute<{ post_id: string; language: string }>(sql`
        SELECT credited.post_id, credited.language FROM (
          SELECT DISTINCT r.post_id, r.language, r.id FROM scriptum_revision_credits rc
          JOIN scriptum_revisions r ON r.organization_id = rc.organization_id AND r.id = rc.revision_id
          WHERE rc.organization_id = ${organizationId} AND rc.contributor_id = ${contributorId}
            ${language === null ? sql`` : sql`AND r.language = ${language}`} OFFSET 0
        ) credited
        WHERE EXISTS (SELECT 1 FROM scriptum_publications p WHERE p.organization_id = ${organizationId} AND p.post_id = credited.post_id
          AND p.language = credited.language AND p.revision_id = credited.id OFFSET 0)
        ORDER BY credited.post_id, credited.language ${limit === undefined ? sql`` : sql`LIMIT ${limit}`}`)
      return rows.map(row => ({ postId: row.post_id, language: row.language }))
    },

    async insertRevisionCredits(organizationId, revisionId, credits) {
      if (credits.length > 0) await tx.insert(revisionCredits).values(credits.map(credit => ({ organizationId, revisionId, ...credit })))
    },
    getRevisionCredits: (organizationId, revisionId) => tx.select({
      revisionId: revisionCredits.revisionId, contributorId: revisionCredits.contributorId, role: revisionCredits.role, ordinal: revisionCredits.ordinal,
    }).from(revisionCredits).where(and(eq(revisionCredits.organizationId, organizationId), eq(revisionCredits.revisionId, revisionId))).orderBy(asc(revisionCredits.ordinal)),
    async listPublicationsByContributor(organizationId, { language, contributorId, category, tag, after, limit }) {
      const withTerm = (kind: "category" | "tag", termId: string | undefined) => termId === undefined ? undefined : sql`EXISTS (SELECT 1 FROM scriptum_revision_terms rt
        WHERE rt.organization_id = ${publications.organizationId} AND rt.revision_id = ${publications.revisionId} AND rt.kind = ${kind} AND rt.term_id = ${termId})`
      const rows = await tx.select({ row: publications, listingKey: exact(publications.firstPublishedAt) }).from(publications).where(and(
        eq(publications.organizationId, organizationId), eq(publications.language, language),
        sql`EXISTS (SELECT 1 FROM scriptum_revision_credits rc WHERE rc.organization_id = ${publications.organizationId}
          AND rc.revision_id = ${publications.revisionId} AND rc.contributor_id = ${contributorId})`,
        sql`EXISTS (SELECT 1 FROM scriptum_contributors c WHERE c.organization_id = ${organizationId} AND c.id = ${contributorId} AND c.state <> 'erased')`,
        withTerm("category", category), withTerm("tag", tag),
        after ? sql`(${publications.firstPublishedAt}, ${publications.postId}) < (${after.listingKey}::timestamptz, ${after.postId}::uuid)` : undefined,
      )).orderBy(sql`${publications.firstPublishedAt} DESC`, sql`${publications.postId} DESC`).limit(limit)
      return rows.map(({ row, listingKey }) => ({
        postId: row.postId, language: row.language, revisionId: row.revisionId, slug: row.slug, publishedAt: row.publishedAt, firstPublishedAt: row.firstPublishedAt, listingKey,
      }))
    },

    async getMediaContributors(organizationId, key) {
      const rows = await tx.select({ contributorId: contributors.id, state: contributors.state }).from(contributors)
        .where(and(eq(contributors.organizationId, organizationId), eq(contributors.avatarMediaKey, key))).orderBy(asc(contributors.id))
      return rows as { contributorId: string; state: "active" | "archived" }[]
    },
    async isMediaReferenced(organizationId, key) {
      const inJson = (column: string) => sql`jsonb_path_exists(${sql.raw(column)}, '$.** ? (@ == $key)', jsonb_build_object('key', ${key}::text))`
      const uses = [
        sql`SELECT 1 FROM scriptum_revision_media WHERE organization_id = ${organizationId} AND media_key = ${key}`,
        sql`SELECT 1 FROM scriptum_contributors WHERE organization_id = ${organizationId} AND avatar_media_key = ${key}`,
        sql`SELECT 1 FROM scriptum_proposals WHERE organization_id = ${organizationId} AND media_keys @> to_jsonb(${key}::text)`,
        sql`SELECT 1 FROM scriptum_agent_schedules WHERE organization_id = ${organizationId} AND task_input IS NOT NULL AND ${inJson("task_input")}`,
        sql`SELECT 1 FROM scriptum_runs WHERE organization_id = ${organizationId} AND task_input IS NOT NULL AND ${inJson("task_input")}`,
        sql`SELECT 1 FROM scriptum_approvals WHERE organization_id = ${organizationId} AND arguments IS NOT NULL AND ${inJson("arguments")}`,
        // Proposals older than 0.3 did not record their keys: any text of the result that equals the key counts.
        sql`SELECT 1 FROM scriptum_proposals WHERE organization_id = ${organizationId} AND media_keys IS NULL AND ${inJson("result")}`,
      ]
      for (const use of uses) if ((await tx.execute(sql`${use} LIMIT 1`)).rows.length > 0) return true
      return false
    },

    lockCommenter: (organizationId, actorId, mode) => advisory(["scriptum.commenter", organizationId, actorId], mode),
    lockContributors: (organizationId, mode) => advisory(["scriptum.contributors", organizationId], mode),
    lockPending: (organizationId, authorId) => advisory(["scriptum.pending", organizationId, authorId], "exclusive"),

    async getCommentThread(organizationId, postId, language, lock) {
      const query = tx.select({ postId: commentThreads.postId, language: commentThreads.language, status: commentThreads.status, updatedAt: commentThreads.updatedAt })
        .from(commentThreads).where(threadIs(organizationId, postId, language))
      const [row] = await (lock === "read" ? query : query.for(lock))
      return row ?? null
    },
    async insertCommentThread(organizationId, postId, language, status) {
      return (await tx.insert(commentThreads).values({ organizationId, postId, language, status }).onConflictDoNothing().returning({ status: commentThreads.status })).length === 1
    },
    async updateCommentThread(organizationId, postId, language, status) {
      await tx.update(commentThreads).set({ status, updatedAt: sql`clock_timestamp()` }).where(threadIs(organizationId, postId, language))
    },
    async insertComment(organizationId, comment) {
      const { rows } = await tx.execute(sql`
        WITH now AS MATERIALIZED (SELECT clock_timestamp() AS at)
        INSERT INTO scriptum_comments (organization_id, id, post_id, language, parent_id, author_id, request_id, request_hash, display_name, body, state, on_revision_id, created_at, first_approved_at)
        SELECT ${organizationId}, ${comment.commentId}::uuid, ${comment.postId}::uuid, ${comment.language}, ${comment.parentId}::uuid, ${comment.authorId}, ${comment.requestId},
          ${comment.requestHash}, ${comment.displayName}, ${comment.body}, ${comment.state}::text, ${comment.onRevisionId}::uuid, now.at, CASE WHEN ${comment.state}::text = 'approved' THEN now.at END
        FROM now ON CONFLICT ON CONSTRAINT scriptum_comments_request_key DO NOTHING RETURNING id`)
      return rows.length === 1
    },
    async findCommentByRequest(organizationId, authorId, requestId) {
      const [row] = await tx.select(commentColumns).from(comments)
        .where(and(eq(comments.organizationId, organizationId), eq(comments.authorId, authorId), eq(comments.requestId, requestId)))
      return row ? toComment(row) : null
    },
    async getComment(organizationId, commentId, lock) {
      const query = tx.select(commentColumns).from(comments).where(commentIs(organizationId, commentId))
      const [row] = await (lock ? query.for(lock) : query)
      return row ? toComment(row) : null
    },
    async countPendingComments(organizationId, authorId) {
      const [row] = await tx.select({ n: sql<number>`count(*)::int` }).from(comments)
        .where(and(eq(comments.organizationId, organizationId), eq(comments.authorId, authorId), sql`${comments.state} = 'pending'`, isNull(comments.removal)))
      return row!.n
    },
    async updateCommentState(organizationId, commentId, state) {
      await tx.update(comments).set({ state, ...(state === "approved" ? { firstApprovedAt: sql`coalesce(${comments.firstApprovedAt}, clock_timestamp())` } : {}) })
        .where(commentIs(organizationId, commentId))
    },
    async removeComment(organizationId, commentId, removal) {
      await tx.update(comments).set({ removal, removedAt: sql`clock_timestamp()`, body: null, displayName: null, requestHash: null }).where(commentIs(organizationId, commentId))
      await tx.update(commentDecisions).set({ note: null })
        .where(and(eq(commentDecisions.organizationId, organizationId), eq(commentDecisions.commentId, commentId), sql`${commentDecisions.note} IS NOT NULL`))
    },
    async listPublicComments(organizationId, { postId, language, rejectedParentReplies, after, limit }) {
      const parent = (column: "state" | "removal") => sql<never>`(SELECT p.${sql.raw(column)} FROM scriptum_comments p
        WHERE p.organization_id = ${outer("organization_id")} AND p.id = ${outer("parent_id")})`
      // One probe per row of the page: without OFFSET 0 the planner may hash every reply of the organization instead.
      const visibleChild = sql<boolean>`EXISTS (SELECT 1 FROM scriptum_comments r WHERE r.organization_id = ${outer("organization_id")}
        AND r.parent_id = ${outer("id")} AND r.state = 'approved' AND r.removal IS NULL OFFSET 0)`
      const rows = await tx.select({ ...commentColumns, parentState: parent("state"), parentRemoval: parent("removal"), hasVisibleChild: visibleChild }).from(comments).where(and(
        eq(comments.organizationId, organizationId), eq(comments.postId, postId), eq(comments.language, language), sql`${comments.state} = 'approved'`,
        after ? sql`(${comments.firstApprovedAt}, ${comments.id}) > (${after.firstApprovedAtKey}::timestamptz, ${after.commentId}::uuid)` : undefined,
        sql`CASE WHEN ${comments.removal} IS NOT NULL THEN ${visibleChild}
          ELSE ${rejectedParentReplies === "visibleWithoutParent" ? sql`true` : sql`${comments.parentId} IS NULL OR ${parent("state")} <> 'rejected'`} END`,
      )).orderBy(asc(comments.firstApprovedAt), asc(comments.id)).limit(limit)
      return rows.map(({ parentState, parentRemoval, hasVisibleChild, ...row }) => ({ ...toComment(row), parentState, parentRemoval, hasVisibleChild }))
    },
    async listMyComments(organizationId, { authorId, postId, languages, after, limit }) {
      if (languages.length === 0) return []
      const rows = await tx.select(commentColumns).from(comments).where(and(
        eq(comments.organizationId, organizationId), eq(comments.authorId, authorId), isNull(comments.removal), inArray(comments.language, languages),
        postId === undefined ? undefined : eq(comments.postId, postId),
        after ? sql`(${comments.createdAt}, ${comments.id}) > (${after.createdAtKey}::timestamptz, ${after.commentId}::uuid)` : undefined,
      )).orderBy(asc(comments.createdAt), asc(comments.id)).limit(limit)
      return rows.map(toComment)
    },
    async listModerationQueue(organizationId, { language, postId, state, reported, after, limit }) {
      const reports = sql`SELECT 1 FROM scriptum_comment_reports r WHERE r.organization_id = ${outer("organization_id")} AND r.comment_id = ${outer("id")}`
      const rows = await tx.select({
        ...commentColumns,
        reasons: sql<ReportReason[]>`ARRAY(SELECT r.reason FROM scriptum_comment_reports r WHERE r.organization_id = ${outer("organization_id")} AND r.comment_id = ${outer("id")})`,
      }).from(comments).where(and(
        eq(comments.organizationId, organizationId), eq(comments.language, language), sql`${comments.state} = ${state}`, isNull(comments.removal),
        postId === undefined ? undefined : eq(comments.postId, postId),
        reported === undefined ? undefined : reported ? sql`EXISTS (${reports})` : sql`NOT EXISTS (${reports})`,
        after ? sql`(${comments.createdAt}, ${comments.id}) > (${after.createdAtKey}::timestamptz, ${after.commentId}::uuid)` : undefined,
      )).orderBy(asc(comments.createdAt), asc(comments.id)).limit(limit)
      return rows.map(({ reasons, ...row }) => ({ ...toComment(row), reportCount: reasons.length, reportReasons: REASONS.filter(reason => reasons.includes(reason)) }))
    },

    async insertCommentDecision(organizationId, { decisionId, ...decision }) {
      await tx.insert(commentDecisions).values({ organizationId, id: decisionId, ...decision })
    },
    async listCommentDecisions(organizationId, commentId) {
      const rows = await tx.select().from(commentDecisions).where(and(eq(commentDecisions.organizationId, organizationId), eq(commentDecisions.commentId, commentId)))
        .orderBy(asc(commentDecisions.createdAt), asc(commentDecisions.id))
      return rows.map(row => ({
        decisionId: row.id, commentId: row.commentId, origin: row.origin, actorId: row.actorId, decision: row.decision,
        fromState: row.fromState, toState: row.toState, reason: row.reason, note: row.note, createdAt: row.createdAt,
      }))
    },
    async insertReport(organizationId, { reportId, ...report }) {
      return (await tx.insert(commentReports).values({ organizationId, id: reportId, ...report }).onConflictDoNothing().returning({ id: commentReports.id })).length === 1
    },
    async findReport(organizationId, commentId, reporterId) {
      const [row] = await tx.select().from(commentReports)
        .where(and(eq(commentReports.organizationId, organizationId), eq(commentReports.commentId, commentId), eq(commentReports.reporterId, reporterId)))
      return row ? { reportId: row.id, commentId: row.commentId, reporterId: row.reporterId, reason: row.reason, createdAt: row.createdAt } : null
    },
    async getCommentReportSummary(organizationId, commentId) {
      const rows = await tx.select({ reason: commentReports.reason, n: sql<number>`count(*)::int` }).from(commentReports)
        .where(and(eq(commentReports.organizationId, organizationId), eq(commentReports.commentId, commentId))).groupBy(commentReports.reason)
      const counts = new Map(rows.map(row => [row.reason, row.n]))
      return Object.fromEntries(REASONS.flatMap(reason => counts.has(reason) ? [[reason, counts.get(reason)!]] : []))
    },

    async eraseCommenterComments(organizationId, actorId, limit) {
      const { rows } = await tx.execute<{ id: string; post_id: string; language: string; live: boolean }>(sql`
        WITH picked AS MATERIALIZED (
          SELECT id, removal IS NULL AS live FROM scriptum_comments WHERE organization_id = ${organizationId} AND author_id = ${actorId} ORDER BY id LIMIT ${limit} FOR UPDATE
        ), now AS MATERIALIZED (SELECT clock_timestamp() AS at), erased AS (
          UPDATE scriptum_comments c SET author_id = NULL, request_id = NULL, author_erased_at = now.at, removal = coalesce(c.removal, 'erased'),
            removed_at = coalesce(c.removed_at, now.at), body = NULL, display_name = NULL, request_hash = NULL
          FROM picked, now WHERE c.organization_id = ${organizationId} AND c.id = picked.id RETURNING c.id, c.post_id, c.language, picked.live
        ) SELECT * FROM erased ORDER BY id`)
      const removed = rows.filter(row => row.live).map(row => row.id)
      if (removed.length > 0) {
        await tx.update(commentDecisions).set({ note: null })
          .where(and(eq(commentDecisions.organizationId, organizationId), inArray(commentDecisions.commentId, removed), sql`${commentDecisions.note} IS NOT NULL`))
      }
      return rows.map(row => ({ commentId: row.id, postId: row.post_id, language: row.language, removed: row.live }))
    },
    async eraseCommenterReports(organizationId, actorId, limit) {
      const { rows } = await tx.execute(sql`
        WITH picked AS MATERIALIZED (
          SELECT id FROM scriptum_comment_reports WHERE organization_id = ${organizationId} AND reporter_id = ${actorId} ORDER BY id LIMIT ${limit} FOR UPDATE
        ) UPDATE scriptum_comment_reports r SET reporter_id = NULL FROM picked WHERE r.organization_id = ${organizationId} AND r.id = picked.id RETURNING r.id`)
      return rows.length
    },
    async eraseCommenterContributors(organizationId, actorId, limit) {
      const { rows } = await tx.execute<{ id: string; linked: boolean }>(sql`
        WITH picked AS MATERIALIZED (
          SELECT id, actor_id IS NOT DISTINCT FROM ${actorId} AS linked FROM scriptum_contributors
          WHERE organization_id = ${organizationId} AND (actor_id = ${actorId} OR created_by = ${actorId}) ORDER BY id LIMIT ${limit} FOR UPDATE
        ), unlinked AS (
          UPDATE scriptum_contributors c SET actor_id = nullif(c.actor_id, ${actorId}), created_by = nullif(c.created_by, ${actorId}), version = c.version + 1
          FROM picked WHERE c.organization_id = ${organizationId} AND c.id = picked.id RETURNING c.id, picked.linked
        ) SELECT * FROM unlinked ORDER BY id`)
      return rows.map(row => ({ contributorId: row.id, actorIdRemoved: row.linked }))
    },
    async countEraseCommenterRemaining(organizationId, actorId) {
      const { rows } = await tx.execute<{ n: number }>(sql`SELECT (
        (SELECT count(*) FROM scriptum_comments WHERE organization_id = ${organizationId} AND author_id = ${actorId})
        + (SELECT count(*) FROM scriptum_comment_reports WHERE organization_id = ${organizationId} AND reporter_id = ${actorId})
        + (SELECT count(*) FROM scriptum_contributors WHERE organization_id = ${organizationId} AND (actor_id = ${actorId} OR created_by = ${actorId})))::int AS n`)
      return rows[0]!.n
    },
    async insertEvents(organizationId, list) {
      if (list.length === 0) return
      const [counter] = await tx.insert(eventPositions).values({ organizationId, lastPosition: list.length })
        .onConflictDoUpdate({ target: eventPositions.organizationId, set: { lastPosition: sql`${eventPositions.lastPosition} + ${list.length}` } })
        .returning({ position: eventPositions.lastPosition })
      await tx.execute(sql`
        INSERT INTO scriptum_events (organization_id, type, post_id, data, position)
        SELECT ${organizationId}, item ->> 'type', (item ->> 'postId')::uuid, item -> 'data', ${counter!.position - list.length}::bigint + n
        FROM jsonb_array_elements(${JSON.stringify(list)}::jsonb) WITH ORDINALITY AS listed (item, n) ORDER BY n`)
    },
  }
}
