import { sql } from "drizzle-orm"
import { bigint, boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core"
import type { AgentReference, Content, ExecutionLimits, JsonObject, JsonValue, Seo, TranslationUsage } from "../core/types.ts"

/** Mirrors `migrations/`, including constraint names; the parity test compares both against the database. */
const organizationId = () => text("organization_id").notNull()
const createdAt = (name: string) => timestamp(name, { withTimezone: true }).notNull().default(sql`clock_timestamp()`)

export const policyVersions = pgTable("scriptum_policy_versions", {
  organizationId: text("organization_id").primaryKey(),
  version: bigint("version", { mode: "number" }).notNull().default(0),
}, () => [check("scriptum_policy_versions_version_check", sql`version >= 0`)])

export const posts = pgTable("scriptum_posts", {
  organizationId: organizationId(),
  id: uuid("id").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: createdAt("created_at"),
}, table => [primaryKey({ columns: [table.organizationId, table.id] })])

export const revisions = pgTable("scriptum_revisions", {
  organizationId: organizationId(),
  id: uuid("id").notNull(),
  postId: uuid("post_id").notNull(),
  language: text("language").notNull(),
  state: text("state", { enum: ["draft", "review", "approved", "published"] }).notNull(),
  parentRevisionId: uuid("parent_revision_id"),
  authorId: text("author_id").notNull(),
  title: text("title").notNull(),
  slug: text("slug").notNull(),
  excerpt: text("excerpt").notNull(),
  metadata: jsonb("metadata").$type<JsonObject>().notNull(),
  document: jsonb("document").$type<JsonValue>().notNull(),
  translatedFromLanguage: text("translated_from_language"),
  translatedFromRevisionId: uuid("translated_from_revision_id"),
  proposalId: uuid("proposal_id"),
  createdAt: createdAt("created_at"),
  documentFormat: text("document_format", { enum: ["host", "tiptap@1"] }).notNull().default("host"),
  seo: jsonb("seo").$type<Partial<Seo>>().notNull().default({}),
  restoredFromRevisionId: uuid("restored_from_revision_id"),
}, table => [primaryKey({ columns: [table.organizationId, table.id] }),
  foreignKey({ name: "scriptum_revisions_organization_id_restored_from_revisio_fkey", columns: [table.organizationId, table.restoredFromRevisionId], foreignColumns: [table.organizationId, table.id] }),
  check("scriptum_revisions_document_format_check", sql`document_format IN ('host', 'tiptap@1')`),
  foreignKey({ name: "scriptum_revisions_organization_id_post_id_fkey", columns: [table.organizationId, table.postId], foreignColumns: [posts.organizationId, posts.id] }),
  foreignKey({ name: "scriptum_revisions_organization_id_parent_revision_id_fkey", columns: [table.organizationId, table.parentRevisionId], foreignColumns: [table.organizationId, table.id] }),
  foreignKey({ name: "scriptum_revisions_organization_id_translated_from_revisio_fkey", columns: [table.organizationId, table.translatedFromRevisionId], foreignColumns: [table.organizationId, table.id] }),
  check("scriptum_revisions_state_check", sql`state IN ('draft', 'review', 'approved', 'published')`),
])

export const variants = pgTable("scriptum_variants", {
  organizationId: organizationId(),
  postId: uuid("post_id").notNull(),
  language: text("language").notNull(),
  currentRevisionId: uuid("current_revision_id").notNull(),
}, table => [primaryKey({ columns: [table.organizationId, table.postId, table.language] }),
  foreignKey({ name: "scriptum_variants_organization_id_post_id_fkey", columns: [table.organizationId, table.postId], foreignColumns: [posts.organizationId, posts.id] }),
  foreignKey({ name: "scriptum_variants_organization_id_current_revision_id_fkey", columns: [table.organizationId, table.currentRevisionId], foreignColumns: [revisions.organizationId, revisions.id] }),
])

export const transitions = pgTable("scriptum_transitions", {
  organizationId: organizationId(),
  id: bigint("id", { mode: "number" }).generatedAlwaysAsIdentity(),
  revisionId: uuid("revision_id").notNull(),
  fromState: text("from_state"),
  toState: text("to_state").notNull(),
  actorId: text("actor_id").notNull(),
  createdAt: createdAt("created_at"),
}, table => [primaryKey({ columns: [table.organizationId, table.id] }),
  foreignKey({ name: "scriptum_transitions_organization_id_revision_id_fkey", columns: [table.organizationId, table.revisionId], foreignColumns: [revisions.organizationId, revisions.id] }),
])

export const publications = pgTable("scriptum_publications", {
  organizationId: organizationId(),
  postId: uuid("post_id").notNull(),
  language: text("language").notNull(),
  revisionId: uuid("revision_id").notNull(),
  slug: text("slug").notNull(),
  publishedAt: createdAt("published_at"),
  firstPublishedAt: createdAt("first_published_at"),
}, table => [primaryKey({ columns: [table.organizationId, table.postId, table.language] }),
  index("scriptum_publications_listing").on(table.organizationId, table.language, table.firstPublishedAt, table.postId),
  unique("scriptum_publications_organization_id_language_slug_key").on(table.organizationId, table.language, table.slug),
  foreignKey({ name: "scriptum_publications_organization_id_post_id_fkey", columns: [table.organizationId, table.postId], foreignColumns: [posts.organizationId, posts.id] }),
  foreignKey({ name: "scriptum_publications_organization_id_revision_id_fkey", columns: [table.organizationId, table.revisionId], foreignColumns: [revisions.organizationId, revisions.id] }),
])

export const publicationHistory = pgTable("scriptum_publication_history", {
  organizationId: organizationId(),
  id: bigint("id", { mode: "number" }).generatedAlwaysAsIdentity(),
  postId: uuid("post_id").notNull(),
  language: text("language").notNull(),
  revisionId: uuid("revision_id").notNull(),
  previousRevisionId: uuid("previous_revision_id"),
  action: text("action").notNull().default("publish"),
  slug: text("slug").notNull(),
  actorId: text("actor_id").notNull(),
  publishedAt: createdAt("published_at"),
}, table => [primaryKey({ columns: [table.organizationId, table.id] }),
  check("scriptum_publication_history_action_check", sql`action IN ('publish', 'unpublish')`),
  foreignKey({ name: "scriptum_publication_history_organization_id_post_id_fkey", columns: [table.organizationId, table.postId], foreignColumns: [posts.organizationId, posts.id] }),
  foreignKey({ name: "scriptum_publication_history_organization_id_revision_id_fkey", columns: [table.organizationId, table.revisionId], foreignColumns: [revisions.organizationId, revisions.id] }),
])

export const operations = pgTable("scriptum_operations", {
  organizationId: organizationId(),
  id: uuid("id").notNull(),
  keyHash: text("key_hash").notNull(),
  payloadHash: text("payload_hash").notNull(),
  delegatorId: text("delegator_id").notNull(),
  postId: uuid("post_id").notNull(),
  sourceLanguage: text("source_language").notNull(),
  sourceRevisionId: uuid("source_revision_id").notNull(),
  targetLanguage: text("target_language").notNull(),
  targetBaseRevisionId: uuid("target_base_revision_id"),
  agent: jsonb("agent").$type<AgentReference>().notNull(),
  options: jsonb("options").$type<JsonObject>().notNull(),
  limits: jsonb("limits").$type<ExecutionLimits>().notNull(),
  generation: text("generation").notNull(),
  regeneratesOperationId: uuid("regenerates_operation_id"),
  status: text("status", { enum: ["requested", "completed"] }).notNull(),
  proposalId: uuid("proposal_id"),
  createdAt: createdAt("created_at"),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, table => [primaryKey({ columns: [table.organizationId, table.id] }),
  unique("scriptum_operations_organization_id_key_hash_key").on(table.organizationId, table.keyHash),
  foreignKey({ name: "scriptum_operations_organization_id_post_id_fkey", columns: [table.organizationId, table.postId], foreignColumns: [posts.organizationId, posts.id] }),
  foreignKey({ name: "scriptum_operations_organization_id_source_revision_id_fkey", columns: [table.organizationId, table.sourceRevisionId], foreignColumns: [revisions.organizationId, revisions.id] }),
  foreignKey({ name: "scriptum_operations_organization_id_target_base_revision_i_fkey", columns: [table.organizationId, table.targetBaseRevisionId], foreignColumns: [revisions.organizationId, revisions.id] }),
  foreignKey({ name: "scriptum_operations_organization_id_regenerates_operation__fkey", columns: [table.organizationId, table.regeneratesOperationId], foreignColumns: [table.organizationId, table.id] }),
  check("scriptum_operations_status_check", sql`status IN ('requested', 'completed')`),
])

export const proposals = pgTable("scriptum_proposals", {
  organizationId: organizationId(),
  id: uuid("id").notNull(),
  operationId: uuid("operation_id").notNull(),
  postId: uuid("post_id").notNull(),
  sourceLanguage: text("source_language").notNull(),
  sourceRevisionId: uuid("source_revision_id").notNull(),
  targetLanguage: text("target_language").notNull(),
  targetBaseRevisionId: uuid("target_base_revision_id"),
  agentVersion: text("agent_version").notNull(),
  executorId: text("executor_id").notNull(),
  state: text("state", { enum: ["pending", "accepted", "rejected", "stale"] }).notNull(),
  mediaKeys: jsonb("media_keys").$type<string[]>(),
  result: jsonb("result").$type<Content>().notNull(),
  usage: jsonb("usage").$type<TranslationUsage>().notNull(),
  decidedBy: text("decided_by"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  acceptedRevisionId: uuid("accepted_revision_id"),
  createdAt: createdAt("created_at"),
}, table => [primaryKey({ columns: [table.organizationId, table.id] }),
  unique("scriptum_proposals_organization_id_operation_id_key").on(table.organizationId, table.operationId),
  foreignKey({ name: "scriptum_proposals_organization_id_operation_id_fkey", columns: [table.organizationId, table.operationId], foreignColumns: [operations.organizationId, operations.id] }),
  foreignKey({ name: "scriptum_proposals_organization_id_accepted_revision_id_fkey", columns: [table.organizationId, table.acceptedRevisionId], foreignColumns: [revisions.organizationId, revisions.id] }),
  check("scriptum_proposals_state_check", sql`state IN ('pending', 'accepted', 'rejected', 'stale')`),
  index("scriptum_proposals_pending").on(table.organizationId, table.postId).where(sql`state = 'pending'`),
])

export const events = pgTable("scriptum_events", {
  organizationId: organizationId(),
  sequence: bigint("sequence", { mode: "number" }).generatedAlwaysAsIdentity(),
  type: text("type").notNull(),
  postId: uuid("post_id"),
  data: jsonb("data").$type<Record<string, string | number | boolean | null>>().notNull(),
  createdAt: createdAt("created_at"),
  position: bigint("position", { mode: "number" }).notNull(),
  id: uuid("id").notNull().default(sql`gen_random_uuid()`),
}, table => [primaryKey({ columns: [table.organizationId, table.sequence] }),
  unique("scriptum_events_organization_id_position_key").on(table.organizationId, table.position),
  uniqueIndex("scriptum_events_one_proposal_creation").on(table.organizationId, sql`(data ->> 'proposalId')`).where(sql`type = 'proposal.created'`),
])

export const eventPositions = pgTable("scriptum_event_positions", {
  organizationId: text("organization_id").primaryKey(),
  lastPosition: bigint("last_position", { mode: "number" }).notNull(),
}, () => [check("scriptum_event_positions_last_position_check", sql`last_position >= 0`)])

export const media = pgTable("scriptum_media", {
  organizationId: organizationId(),
  key: text("key").notNull(),
  mimeType: text("mime_type").notNull(),
  bytes: bigint("bytes", { mode: "number" }).notNull(),
  width: integer("width"),
  height: integer("height"),
  createdBy: text("created_by").notNull(),
  createdAt: createdAt("created_at"),
}, table => [primaryKey({ columns: [table.organizationId, table.key] }),
  check("scriptum_media_bytes_check", sql`bytes >= 0`),
  check("scriptum_media_width_check", sql`width > 0`),
  check("scriptum_media_height_check", sql`height > 0`),
])

export const revisionMedia = pgTable("scriptum_revision_media", {
  organizationId: organizationId(),
  revisionId: uuid("revision_id").notNull(),
  mediaKey: text("media_key").notNull(),
}, table => [primaryKey({ columns: [table.organizationId, table.revisionId, table.mediaKey] }),
  foreignKey({ name: "scriptum_revision_media_organization_id_revision_id_fkey", columns: [table.organizationId, table.revisionId], foreignColumns: [revisions.organizationId, revisions.id] }),
  foreignKey({ name: "scriptum_revision_media_organization_id_media_key_fkey", columns: [table.organizationId, table.mediaKey], foreignColumns: [media.organizationId, media.key] }),
  index("scriptum_revision_media_by_key").on(table.organizationId, table.mediaKey),
])

const termKind = (name: string) => text(name, { enum: ["category", "tag"] }).notNull()

export const terms = pgTable("scriptum_terms", {
  organizationId: organizationId(),
  id: uuid("id").notNull(),
  kind: termKind("kind"),
  parentId: uuid("parent_id"),
  archived: boolean("archived").notNull().default(false),
  createdBy: text("created_by").notNull(),
  createdAt: createdAt("created_at"),
}, table => [primaryKey({ columns: [table.organizationId, table.id] }),
  foreignKey({ name: "scriptum_terms_organization_id_parent_id_fkey", columns: [table.organizationId, table.parentId], foreignColumns: [table.organizationId, table.id] }),
  check("scriptum_terms_kind_check", sql`kind IN ('category', 'tag')`),
  check("scriptum_terms_parent_check", sql`parent_id IS NULL OR parent_id <> id`),
])

export const termLocalizations = pgTable("scriptum_term_localizations", {
  organizationId: organizationId(),
  termId: uuid("term_id").notNull(),
  kind: termKind("kind"),
  language: text("language").notNull(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  description: text("description").notNull().default(""),
  updatedAt: createdAt("updated_at"),
}, table => [primaryKey({ columns: [table.organizationId, table.termId, table.language] }),
  unique("scriptum_term_localizations_slug_key").on(table.organizationId, table.kind, table.language, table.slug),
  foreignKey({ name: "scriptum_term_localizations_organization_id_term_id_fkey", columns: [table.organizationId, table.termId], foreignColumns: [terms.organizationId, terms.id] }),
  check("scriptum_term_localizations_kind_check", sql`kind IN ('category', 'tag')`),
])

export const revisionTerms = pgTable("scriptum_revision_terms", {
  organizationId: organizationId(),
  revisionId: uuid("revision_id").notNull(),
  termId: uuid("term_id").notNull(),
  kind: termKind("kind"),
  ordinal: smallint("ordinal").notNull(),
}, table => [primaryKey({ columns: [table.organizationId, table.revisionId, table.termId] }),
  foreignKey({ name: "scriptum_revision_terms_organization_id_revision_id_fkey", columns: [table.organizationId, table.revisionId], foreignColumns: [revisions.organizationId, revisions.id] }),
  foreignKey({ name: "scriptum_revision_terms_organization_id_term_id_fkey", columns: [table.organizationId, table.termId], foreignColumns: [terms.organizationId, terms.id] }),
  check("scriptum_revision_terms_kind_check", sql`kind IN ('category', 'tag')`),
  check("scriptum_revision_terms_ordinal_check", sql`ordinal >= 0`),
  index("scriptum_revision_terms_by_term").on(table.organizationId, table.termId),
])

export const schedules = pgTable("scriptum_schedules", {
  organizationId: organizationId(),
  id: uuid("id").notNull(),
  postId: uuid("post_id").notNull(),
  language: text("language").notNull(),
  revisionId: uuid("revision_id").notNull(),
  expectedPublishedRevisionId: uuid("expected_published_revision_id"),
  actorId: text("actor_id").notNull(),
  publishAt: timestamp("publish_at", { withTimezone: true }).notNull(),
  state: text("state", { enum: ["scheduled", "executed", "cancelled", "failed"] }).notNull(),
  failureCode: text("failure_code"),
}, table => [primaryKey({ columns: [table.organizationId, table.id] }),
  foreignKey({ name: "scriptum_schedules_organization_id_post_id_fkey", columns: [table.organizationId, table.postId], foreignColumns: [posts.organizationId, posts.id] }),
  foreignKey({ name: "scriptum_schedules_organization_id_revision_id_fkey", columns: [table.organizationId, table.revisionId], foreignColumns: [revisions.organizationId, revisions.id] }),
  check("scriptum_schedules_state_check", sql`state IN ('scheduled', 'executed', 'cancelled', 'failed')`),
  uniqueIndex("scriptum_schedules_active").on(table.organizationId, table.postId, table.language).where(sql`state = 'scheduled'`),
  index("scriptum_schedules_due").on(table.publishAt, table.id).where(sql`state = 'scheduled'`),
])

export const tables = {
  schedules,
  policyVersions,
  posts,
  revisions,
  variants,
  transitions,
  publications,
  publicationHistory,
  operations,
  proposals,
  events,
  eventPositions,
  media,
  revisionMedia,
  terms,
  termLocalizations,
  revisionTerms,
}
