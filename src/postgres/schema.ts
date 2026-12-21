import { bigint, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core"
import type { AgentReference, Content, ExecutionLimits, JsonObject, JsonValue, TranslationUsage } from "../core/types.ts"

/** Mirrors `migrations/`; the schema test compares both against the database. */
const organizationId = () => text("organization_id").notNull()

export const policyVersions = pgTable("scriptum_policy_versions", {
  organizationId: text("organization_id").primaryKey(),
  version: bigint("version", { mode: "number" }).notNull().default(0),
})

export const posts = pgTable("scriptum_posts", {
  organizationId: organizationId(),
  id: uuid("id").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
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
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.organizationId, table.id] })])

export const variants = pgTable("scriptum_variants", {
  organizationId: organizationId(),
  postId: uuid("post_id").notNull(),
  language: text("language").notNull(),
  currentRevisionId: uuid("current_revision_id").notNull(),
}, table => [primaryKey({ columns: [table.organizationId, table.postId, table.language] })])

export const transitions = pgTable("scriptum_transitions", {
  organizationId: organizationId(),
  id: bigint("id", { mode: "number" }).generatedAlwaysAsIdentity(),
  revisionId: uuid("revision_id").notNull(),
  fromState: text("from_state"),
  toState: text("to_state").notNull(),
  actorId: text("actor_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.organizationId, table.id] })])

export const publications = pgTable("scriptum_publications", {
  organizationId: organizationId(),
  postId: uuid("post_id").notNull(),
  language: text("language").notNull(),
  revisionId: uuid("revision_id").notNull(),
  slug: text("slug").notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.organizationId, table.postId, table.language] })])

export const publicationHistory = pgTable("scriptum_publication_history", {
  organizationId: organizationId(),
  id: bigint("id", { mode: "number" }).generatedAlwaysAsIdentity(),
  postId: uuid("post_id").notNull(),
  language: text("language").notNull(),
  revisionId: uuid("revision_id").notNull(),
  previousRevisionId: uuid("previous_revision_id"),
  slug: text("slug").notNull(),
  actorId: text("actor_id").notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.organizationId, table.id] })])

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
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, table => [primaryKey({ columns: [table.organizationId, table.id] })])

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
  result: jsonb("result").$type<Content>().notNull(),
  usage: jsonb("usage").$type<TranslationUsage>().notNull(),
  decidedBy: text("decided_by"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  acceptedRevisionId: uuid("accepted_revision_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.organizationId, table.id] })])

export const events = pgTable("scriptum_events", {
  organizationId: organizationId(),
  sequence: bigint("sequence", { mode: "number" }).generatedAlwaysAsIdentity(),
  type: text("type").notNull(),
  postId: uuid("post_id"),
  data: jsonb("data").$type<Record<string, string | number | boolean | null>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.organizationId, table.sequence] })])

export const tables = {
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
}
