import { randomUUID } from "node:crypto"
import type { z } from "zod"
import { compareRevisions, topLevel } from "./compare.ts"
import { checkDefinition, checkDocument, DOCUMENT_FORMAT, type BlocksDefinition } from "./blocks.ts"
import type { ScheduleRecord, DocumentFormat, OperationRecord, ProposalRecord, PublicationRecord, RevisionRecord, Store, StoreTransaction } from "./store.ts"
import type {
  AuthorizationRequest,
  BlockSchema,
  CompletionInput,
  CompletionView,
  Content,
  Context,
  CreatePostInput,
  ErrorCode,
  Issue,
  JsonObject,
  Limits,
  OperationView,
  PolicyAction,
  PolicyPort,
  Principal,
  ProposalView,
  ListEventsInput,
  ListPublishedInput,
  EventPage,
  CompareInput,
  MediaStoragePort,
  MediaUsage,
  AcknowledgeInput,
  RestoreInput,
  RevisionComparison,
  VariantSummary,
  MediaView,
  PublishedLookup,
  PublishedPage,
  PublishedSummary,
  PublishedView,
  CreateTermInput,
  EditorialTermView,
  ListTermsInput,
  LocalizeTermInput,
  MediaInfo,
  Seo,
  TermAssignment,
  TermKind,
  TermView,
  ClockPort, DueReport, DueOutcome, DueItemReport, DueItemResult, DueCursorPosition, DuePage, DueDetailedReport, DueRunner, DueUtcInstant, ScheduleInput,
  AgentsRunner, AgentsStore, AgentsStoreTransaction, ModelRegistryPort, ToolRegistryPort, RunMemoryPort,
  UnpublishInput,
  PublishInput,
  RegenerationRequest,
  Result,
  RevisionRef,
  RevisionState,
  SaveDraftInput,
  ScriptumError,
  TelemetryEvent,
  TelemetryPort,
  TranslationJob,
  TranslationRequest,
  TranslationUsage,
  VariantView,
} from "./types.ts"
import { AGENTS_STORE, ANY_LANGUAGE } from "./types.ts"
import { AGENTS_STORE_PRIMITIVES, type AgentProposalRecord, type AgentVersionRecord, type AgentRecord, type ApprovalRecord, type BudgetPeriodRecord, type BudgetScopeRecord, type RetentionDecisionRecord, type RunAttemptRecord, type RunRecord, type RunStepRecord, type SkillRecord, type SkillVersionRecord } from "./agents/contracts.ts"
import { AgentsRetentionRequiredError, AgentsStoreRequiredError } from "./agents/errors.ts"
import { validateToolInputSchema } from "./agents/json-schema.ts"
import { AGENT_DEFAULTS, INHERIT_LIMIT_KEYS, INSTANCE_ONLY_LIMIT_KEYS, MAX_PERIOD_MICROS, MAX_SAFE_BIGINT, safeNumberOrNull, toBigInt, type EffectiveAgentLimits } from "./agents/constants.ts"
import { bytes as jsonBytes, defaultLimits, digest, id, schemas, validateDocument, zodIssues } from "./validation.ts"
import { packageVersion } from "./version.ts"

/**
 * Named points where tests may pause or inject faults. Do not use in production.
 * @deprecated Since 0.3.0; wrap the `Store` port instead. Removed in a later minor release.
 */
export type Checkpoint = "authorized" | "policy.locked" | "operation.before-insert" | "proposal.inserted"

interface AgentsOptions {
  enabled?: boolean
  retention?: boolean
  allowedAutonomy?: ("supervised" | "propose")[]
  requireApproval?: { tools?: string[]; effects?: ("propose" | "external")[] }
  memory?: RunMemoryPort
  models?: ModelRegistryPort
  tools?: ToolRegistryPort
}

const AGENTS_KEYS = new Set(["enabled", "retention", "allowedAutonomy", "requireApproval", "memory", "models", "tools"])
const AUTHORING_TOOL_NAMES = new Set([
  "create_post", "save_draft", "submit_for_review", "approve_revision", "publish_revision",
  "schedule_publication", "cancel_schedule", "acknowledge_source", "unpublish", "restore_revision",
  "request_translation", "regenerate_translation", "get_translation_job", "complete_translation",
  "accept_proposal", "reject_proposal", "get_proposal", "get_variant", "list_variants",
  "compare_revisions", "get_published", "list_published", "create_term", "localize_term",
  "move_term", "archive_term", "list_terms", "register_media", "get_media_usage",
  "create_skill", "create_skill_version", "create_agent", "create_agent_version", "activate_agent_version",
  "archive_agent", "get_agent", "list_agents", "get_agent_version", "list_skills", "get_skill_version",
  "set_budget", "get_budget", "start_run", "get_run", "list_runs", "cancel_run", "decide_approval",
  "purge_run", "claim_run", "renew_lease", "reserve_step", "settle_step", "call_run_tool",
  "record_tool_result", "finish_run", "register_memory_write",
])
const isAuthoringToolName = (toolId: string) => {
  if (AUTHORING_TOOL_NAMES.has(toolId)) return true
  const last = toolId.split(/[:/]/).pop()
  return last !== undefined && AUTHORING_TOOL_NAMES.has(last)
}
const isFunction = (value: unknown): value is (...args: never[]) => unknown => typeof value === "function"
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null

function validAgentsStore(store: Store): AgentsStore | null {
  const marker = (store as Partial<AgentsStore>)[AGENTS_STORE]
  if (!isRecord(marker) || marker.version !== 1 || !Array.isArray(marker.primitives)) return null
  if (!AGENTS_STORE_PRIMITIVES.every(name => marker.primitives.includes(name))) return null
  if (marker.primitives.length !== AGENTS_STORE_PRIMITIVES.length) return null
  return typeof (store as AgentsStore).transaction === "function" ? store as AgentsStore : null
}

function validateOption(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function validateAgentsOptions(options: ScriptumOptions, hasStore: boolean) {
  const agents = options.agents
  if (agents !== undefined && !isRecord(agents)) throw new Error("agents must be an object")
  const raw = (agents ?? {}) as Record<string, unknown>
  for (const key of Object.keys(raw)) validateOption(AGENTS_KEYS.has(key), `Unknown agents option: ${key}`)
  validateOption(raw.enabled === undefined || typeof raw.enabled === "boolean", "agents.enabled must be a boolean")
  validateOption(raw.retention === undefined || typeof raw.retention === "boolean", "agents.retention must be a boolean")
  const enabled = raw.enabled === true
  if (enabled) {
    validateOption(isRecord(raw.models) && isFunction(raw.models.describe), "agents.models.describe is required when agents are enabled")
    validateOption(isRecord(raw.tools) && isFunction(raw.tools.describe), "agents.tools.describe is required when agents are enabled")
  }
  if (raw.models !== undefined) validateOption(isRecord(raw.models) && isFunction(raw.models.describe), "agents.models must provide describe")
  if (raw.tools !== undefined) validateOption(isRecord(raw.tools) && isFunction(raw.tools.describe), "agents.tools must provide describe")
  if (raw.memory !== undefined) {
    const memory = raw.memory
    validateOption(isRecord(memory) && isFunction(memory.fence) && isFunction(memory.load) && isFunction(memory.save) && isFunction(memory.remove),
      "agents.memory must provide fence, load, save and remove")
  }
  if (raw.allowedAutonomy !== undefined) {
    const autonomy = raw.allowedAutonomy
    validateOption(Array.isArray(autonomy) && autonomy.length > 0 && autonomy.every(value => value === "supervised" || value === "propose"),
      "agents.allowedAutonomy must be a non-empty subset of supervised and propose")
  }
  if (raw.requireApproval !== undefined) {
    const approval = raw.requireApproval
    validateOption(isRecord(approval), "agents.requireApproval must be an object")
    for (const key of Object.keys(approval)) validateOption(key === "tools" || key === "effects", `Unknown requireApproval option: ${key}`)
    if (approval.tools !== undefined) {
      validateOption(Array.isArray(approval.tools) && approval.tools.length <= 32 && new Set(approval.tools).size === approval.tools.length
        && approval.tools.every(tool => typeof tool === "string" && tool.length >= 1 && tool.length <= 200), "agents.requireApproval.tools must have at most 32 unique tool IDs")
    }
    if (approval.effects !== undefined) {
      validateOption(Array.isArray(approval.effects) && approval.effects.every(effect => effect === "propose" || effect === "external")
        && new Set(approval.effects).size === approval.effects.length, "agents.requireApproval.effects must be a subset of propose and external")
    }
  }
  const retention = raw.retention ?? hasStore
  if (!hasStore && (enabled || raw.retention === true)) throw new AgentsStoreRequiredError()
  if (hasStore && raw.retention === false) throw new AgentsRetentionRequiredError()
  void retention
  const suppliedLimits = options.limits ?? {}
  const limits = { ...AGENT_DEFAULTS, ...suppliedLimits }
  const int = (value: unknown, min: number, max: number, name: string) => {
    validateOption(Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max, `Invalid limits.${name}`)
  }
  int(limits.maxSteps, 1, 100, "maxSteps")
  int(limits.maxTokensPerStep, 256, 1_000_000_000, "maxTokensPerStep")
  int(limits.maxPriceMicrosPerMillion, 0, 4_000_000_000, "maxPriceMicrosPerMillion")
  int(limits.maxOutputTokens, 256, limits.maxTokensPerStep, "maxOutputTokens")
  int(limits.maxCostMicros, 0, MAX_PERIOD_MICROS, "maxCostMicros")
  int(limits.maxToolCalls, 1, 1_000, "maxToolCalls")
  int(limits.maxAttempts, 1, 20, "maxAttempts")
  int(limits.timeoutMs, 1_000, Number.MAX_SAFE_INTEGER, "timeoutMs")
  int(limits.approvalMs, 60_000, 31_536_000_000, "approvalMs")
  int(limits.allowedSeconds, 1, 600, "allowedSeconds")
  int(limits.leaseMs, 10_000, 600_000, "leaseMs")
  int(limits.retentionDays, 1, 3_650, "retentionDays")
  int(limits.maxRunAgeMs, 1, Number.MAX_SAFE_INTEGER, "maxRunAgeMs")
  validateOption(limits.maxRunAgeMs >= limits.timeoutMs && limits.maxRunAgeMs >= limits.approvalMs, "limits.maxRunAgeMs must be at least timeoutMs and approvalMs")
}

export interface ScriptumOptions {
  store: Store
  policy: PolicyPort
  /**
   * Block registry for Tiptap JSON documents (stored as `tiptap@1`). Required unless `blocks` is set.
   * Build it with `defineBlocks`.
   */
  content?: BlocksDefinition
  /**
   * Standard Schema validator for host-format documents (0.2). When `content` is also set, both must accept a document.
   * @deprecated Prefer `content`; kept for documents in the host format.
   */
  blocks?: BlockSchema
  /** MIME patterns for SEO images, default image/*. */
  seoImageTypes?: readonly string[]
  /** Scheduling clock; defaults to system time. */
  clock?: ClockPort
  /** Host media storage for registration. */
  media?: MediaStoragePort
  /** Languages enabled by the host (BCP 47). */
  languages: string[]
  telemetry?: TelemetryPort
  limits?: Partial<Limits>
  /** @deprecated Since 0.3.0; wrap the `Store` port to pause or inject faults in tests. */
  checkpoint?: (name: Checkpoint) => void | Promise<void>
  /** Optional S3a Automation configuration (validated before any command). */
  agents?: AgentsOptions
}

export interface Scriptum {
  /** `mediaKeys`: registered keys used by the new revision (document and SEO), sorted. */
  createPost(ctx: Context, input: CreatePostInput): Promise<Result<{ postId: string; revisionId: string; mediaKeys: string[] }>>
  saveDraft(ctx: Context, input: SaveDraftInput): Promise<Result<{ revisionId: string; mediaKeys: string[] }>>
  submitForReview(ctx: Context, input: RevisionRef): Promise<Result<{ revisionId: string; state: RevisionState }>>
  approve(ctx: Context, input: RevisionRef): Promise<Result<{ revisionId: string; state: RevisionState }>>
  unpublish(ctx: Context, input: UnpublishInput): Promise<Result<{ revisionId: string }>>
  schedulePublication(ctx: Context, input: ScheduleInput): Promise<Result<{ scheduleId: string }>>
  cancelSchedule(ctx: Context, input: { scheduleId: string }): Promise<Result<{ scheduleId: string }>>
  runDuePublications(input: { limit: number }): Promise<Result<DueReport>>
  publish(ctx: Context, input: PublishInput): Promise<Result<{ revisionId: string }>>
  requestTranslation(ctx: Context, input: TranslationRequest): Promise<Result<OperationView>>
  regenerateTranslation(ctx: Context, input: RegenerationRequest): Promise<Result<OperationView>>
  getTranslationJob(ctx: Context, input: { operationId: string }): Promise<Result<TranslationJob>>
  completeTranslation(ctx: Context, input: CompletionInput): Promise<Result<CompletionView>>
  acceptProposal(ctx: Context, input: { proposalId: string }): Promise<Result<{ revisionId: string; mediaKeys: string[] }>>
  rejectProposal(ctx: Context, input: { proposalId: string }): Promise<Result<{ proposalId: string }>>
  getProposal(ctx: Context, input: { proposalId: string }): Promise<Result<ProposalView>>
  getVariant(ctx: Context, input: { postId: string; language: string }): Promise<Result<VariantView>>
  getPublished(ctx: Context, input: PublishedLookup): Promise<Result<PublishedView>>
  /** Lists publications in one language, newest first publication first, with a stable cursor. */
  listPublished(ctx: Context, input: ListPublishedInput): Promise<Result<PublishedPage>>
  /** Every language of a post the actor may read, with state, publication and translation origin. */
  listVariants(ctx: Context, input: { postId: string }): Promise<Result<VariantSummary[]>>
  /** Field and block differences between two revisions of the same post and language. */
  compareRevisions(ctx: Context, input: CompareInput): Promise<Result<RevisionComparison>>
  /** New draft with the current translation and a new source revision. */
  acknowledgeSource(ctx: Context, input: AcknowledgeInput): Promise<Result<{ revisionId: string; mediaKeys: string[] }>>
  restoreRevision(ctx: Context, input: RestoreInput): Promise<Result<{ revisionId: string; mediaKeys: string[] }>>
  /** Revisions and publications that reference a media key, limited to languages the actor may read. */
  getMediaUsage(ctx: Context, input: { key: string }): Promise<Result<MediaUsage>>
  /** Creates a category or tag with its first localization. */
  createTerm(ctx: Context, input: CreateTermInput): Promise<Result<{ termId: string }>>
  /** Adds or replaces the name, slug and description of a term in one language. */
  localizeTerm(ctx: Context, input: LocalizeTermInput): Promise<Result<{ termId: string; previousSlug: string | null }>>
  /** Moves a category under another one (or to the root); cycles and trees deeper than `termDepth` are refused. */
  moveTerm(ctx: Context, input: { termId: string; parentId: string | null }): Promise<Result<{ termId: string }>>
  /** Stops new assignments; revisions and publications that use the term keep it. Nothing is deleted. */
  archiveTerm(ctx: Context, input: { termId: string }): Promise<Result<{ termId: string; archived: boolean }>>
  /** Localized terms of a language: every term (`editorial`) or only those used by publications (`public`). */
  listTerms(ctx: Context, input: ListTermsInput): Promise<Result<(TermView | EditorialTermView)[]>>
  /** Registers a key from the host storage so documents can reference it. */
  registerMedia(ctx: Context, input: { key: string }): Promise<Result<MediaView>>
  /**
   * Host call without a context: events of one organization in delivery order. Each committed event is
   * returned exactly once to a reader that always passes back the returned cursor.
   */
  listEvents(input: ListEventsInput): Promise<Result<EventPage>>
  /** Call after the host commits a revocation; decisions taken under older versions stop producing effects. */
  advancePolicyVersion(organizationId: string): Promise<number>
}

const POLICY_ATTEMPTS = 3

/** Internal error type shared by service classification; not re-exported from the package entry. */
export class Failure extends Error {
  readonly error: ScriptumError
  constructor(code: ErrorCode, message: string, issues?: Issue[], reason?: string) {
    super(message)
    this.error = { code, message, retryable: code === "unavailable", ...(issues ? { issues } : {}), ...(reason ? { reason } : {}) }
  }
}

const fail = (code: ErrorCode, message: string, issues?: Issue[], reason?: string): never => { throw new Failure(code, message, issues, reason) }
const conflict = (reason: string, message = reason): never => fail("conflict", message, undefined, reason)
const accessDenied = (reason: string, message = reason): never => fail("access_denied", message, undefined, reason)

function isTransient(error: unknown): boolean {
  for (let current: unknown = error; current; current = (current as { cause?: unknown }).cause) {
    const code = (current as { code?: unknown }).code
    if (typeof code === "string" && (/^(08|40|53|57P)/.test(code) || ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT"].includes(code))) return true
  }
  return false
}

/** One classification for due-runner items and listing: the full transient predicate plus Failure unavailable. */
function isTransientError(error: unknown): boolean {
  return isTransient(error) || (error instanceof Failure && error.error.code === "unavailable")
}

interface Check {
  principal: Principal
  action: PolicyAction
  language: string
  postId?: string
  agentId?: string
  agentVersionId?: string
  runId?: string
}

interface Meter {
  policyAttempts: number
  usage?: TranslationUsage
}

const RETRY = Symbol("retry")

/** Opaque cursors: versioned, bound to the organization (by digest) and, for listings, to the language. */
type CursorBody =
  | { v: 2; k: "events"; o: string; p: number; e: string | null }
  | { v: 1; k: "published"; o: string; l: string; f: string; t: string; p: string }
  | { v: 1; k: "runs"; o: string; t: string; id: string }
  | { v: 1; k: "retention"; o: string; t: string; id: string }
  | { v: 1; k: "reapRuns"; organizationId: string; runId: string }

const tenant = (organizationId: string) => digest(["scriptum.cursor", organizationId]).slice(0, 16)
const encodeCursor = (body: CursorBody) => `c1.${Buffer.from(JSON.stringify(body)).toString("base64url")}`

function decodeCursor(cursor: string): Record<string, unknown> {
  const invalid = () => fail("invalid_input", "Unknown or malformed cursor", [{ path: "cursor", message: "Pass back a cursor returned by Scriptum" }])
  if (!cursor.startsWith("c1.")) return invalid()
  try {
    const body: unknown = JSON.parse(Buffer.from(cursor.slice(3), "base64url").toString("utf8"))
    return typeof body === "object" && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : invalid()
  } catch {
    return invalid()
  }
}

/**
 * Event cursors (version 2) carry the position and the identity of the last delivered event. Version 1 was
 * only emitted by pre-release builds of 0.3.0 and is refused like any unknown cursor.
 */
function decodeEventCursor(organizationId: string, cursor: string): { position: number; id: string | null } {
  const body = decodeCursor(cursor)
  const valid = body.v === 2 && body.k === "events" && body.o === tenant(organizationId)
    && Number.isSafeInteger(body.p) && (body.p as number) >= 0
    && (body.p === 0 ? body.e === null : typeof body.e === "string" && id.safeParse(body.e).success)
  if (!valid) return fail("invalid_input", "The cursor does not belong to this organization's events", [{ path: "after", message: "Invalid cursor" }])
  return { position: body.p as number, id: body.e as string | null }
}

function decodeListingCursor(organizationId: string, language: string, filter: string, cursor: string) {
  const body = decodeCursor(cursor)
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/
  if (body.v !== 1 || body.k !== "published" || body.o !== tenant(organizationId) || body.l !== language || (body.f === undefined ? "|" : body.f) !== filter
    || typeof body.t !== "string" || !iso.test(body.t) || typeof body.p !== "string" || !id.safeParse(body.p).success) {
    return fail("invalid_input", "The cursor does not belong to this listing", [{ path: "cursor", message: "Invalid cursor" }])
  }
  return { firstPublishedAt: body.t, postId: body.p }
}
const MOVED = Symbol("moved")

const DUE_UTC = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{6})Z$/
const pad = (value: number, width: number) => String(value).padStart(width, "0")
function isRealUtcInstant(value: string): value is DueUtcInstant {
  const match = DUE_UTC.exec(value)
  if (!match) return false
  const [year, month, day, hour, minute, second, fraction] = match.slice(1).map(Number) as [number, number, number, number, number, number, number]
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!
  if (day < 1 || day > days) return false
  const roundTrip = `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}T${pad(hour, 2)}:${pad(minute, 2)}:${pad(second, 2)}.${pad(fraction, 6)}Z`
  return roundTrip === value
}
function dueInstantOf(date: Date): DueUtcInstant {
  const iso = date.toISOString()
  // JS Date has millisecond precision; complete the remaining three microsecond digits with zeros.
  return `${iso.slice(0, 23)}000Z`
}
type DueCursorBody = { v: 1; k: "due"; cutoff: DueUtcInstant; publishAt: DueUtcInstant; id: string; organizationId: string }
const encodeDueCursor = (body: DueCursorBody) => `c1.${Buffer.from(JSON.stringify(body)).toString("base64url")}`
function decodeDueCursor(cursor: string): { cutoff: DueUtcInstant; after: DueCursorPosition } {
  const invalid = () => fail("invalid_input", "Unknown or malformed due cursor", [{ path: "rotation.cursor", message: "Pass back a cursor returned by Scriptum" }])
  if (!cursor.startsWith("c1.")) return invalid()
  let body: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor.slice(3), "base64url").toString("utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return invalid()
    body = parsed as Record<string, unknown>
  } catch { return invalid() }
  if (Object.keys(body).sort().join(",") !== "cutoff,id,k,organizationId,publishAt,v") return invalid()
  const { v, k, cutoff, publishAt, id: rowId, organizationId } = body
  if (v !== 1 || k !== "due" || typeof cutoff !== "string" || !isRealUtcInstant(cutoff)
    || typeof publishAt !== "string" || !isRealUtcInstant(publishAt) || publishAt > cutoff
    || typeof rowId !== "string" || !id.safeParse(rowId).success
    || typeof organizationId !== "string" || organizationId.length < 1 || organizationId.length > 200) return invalid()
  return { cutoff, after: { publishAt, id: rowId, organizationId } }
}

function encodeRunsCursor(organizationId: string, t: string, idValue: string) {
  return encodeCursor({ v: 1, k: "runs", o: tenant(organizationId), t, id: idValue })
}
function decodeRunsCursor(organizationId: string, cursor: string): { createdAt: string; id: string } {
  const body = decodeCursor(cursor)
  if (body.v !== 1 || body.k !== "runs" || body.o !== tenant(organizationId) || typeof body.t !== "string" || !isRealUtcInstant(body.t)
    || typeof body.id !== "string" || !id.safeParse(body.id).success) {
    return fail("invalid_input", "The cursor does not belong to this listing", [{ path: "cursor", message: "Invalid cursor" }])
  }
  return { createdAt: body.t, id: body.id }
}
function encodeRetentionCursor(organizationId: string, t: string, idValue: string) {
  return encodeCursor({ v: 1, k: "retention", o: tenant(organizationId), t, id: idValue })
}
function decodeRetentionCursor(organizationId: string, cursor: string): { endedAt: string; id: string } {
  const body = decodeCursor(cursor)
  if (body.v !== 1 || body.k !== "retention" || body.o !== tenant(organizationId) || typeof body.t !== "string" || !isRealUtcInstant(body.t)
    || typeof body.id !== "string" || !id.safeParse(body.id).success) {
    return fail("invalid_input", "The cursor does not belong to this retention rotation", [{ path: "cursor", message: "Invalid cursor" }])
  }
  return { endedAt: body.t, id: body.id }
}
function encodeReapCursor(organizationId: string, runId: string) {
  return encodeCursor({ v: 1, k: "reapRuns", organizationId, runId })
}
function decodeReapCursor(cursor: string): { organizationId: string; runId: string } {
  const invalid = () => fail("invalid_input", "Unknown or malformed reapRuns cursor", [{ path: "cursor", message: "Pass back a cursor returned by Scriptum" }])
  if (!cursor.startsWith("c1.")) return invalid()
  let body: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor.slice(3), "base64url").toString("utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return invalid()
    body = parsed as Record<string, unknown>
  } catch { return invalid() }
  if (Object.keys(body).sort().join(",") !== "k,organizationId,runId,v") return invalid()
  if (body.v !== 1 || body.k !== "reapRuns" || typeof body.organizationId !== "string"
    || body.organizationId.length < 1 || body.organizationId.length > 200
    || typeof body.runId !== "string" || !id.safeParse(body.runId).success) return invalid()
  return { organizationId: body.organizationId, runId: body.runId }
}

export function createScriptum(options: ScriptumOptions): Scriptum & DueRunner & AgentsRunner {
  const { store, policy, blocks, telemetry } = options
  const agentsStore = validAgentsStore(store)
  validateAgentsOptions(options, agentsStore !== null)
  const agentsEnabled = options.agents?.enabled === true
  const registry = options.content
  if (!registry && !blocks) throw new Error("createScriptum needs a block registry (`content`) or a `blocks` schema")
  if (registry) checkDefinition(registry)
  const limits: Limits = { ...defaultLimits, ...options.limits }
  limits.termDepth = Number.isFinite(limits.termDepth) ? Math.min(3, limits.termDepth) : 3
  const input = schemas(limits, options.languages)
  const agentLimits: EffectiveAgentLimits = { ...AGENT_DEFAULTS, ...(options.limits ?? {}) }
  const checkpoint = async (name: Checkpoint) => { await options.checkpoint?.(name) }

  /** Telemetry is best effort per event: a thrown error or rejected promise never changes a result. */
  const emitTelemetry = (event: TelemetryEvent) => {
    try {
      const pending: unknown = telemetry?.record(event)
      // An async implementation may reject later; that must never become an unhandled rejection.
      if (pending instanceof Promise) pending.catch(() => {})
    } catch {
      // Ignore telemetry failures; later events and the persisted state remain authoritative.
    }
  }

  async function command<T>(name: string, ctx: Context, work: (meter: Meter) => Promise<T>): Promise<Result<T>> {
    const started = performance.now()
    const meter: Meter = { policyAttempts: 0 }
    const finish = (outcome: TelemetryEvent["outcome"]) => {
      emitTelemetry({
        command: name,
        outcome,
        durationMs: Math.round(performance.now() - started),
        policyAttempts: meter.policyAttempts,
        packageVersion,
        ...(meter.usage ? { usage: meter.usage } : {}),
      })
    }
    try {
      parse(input.context, ctx)
      const value = await work(meter)
      finish("ok")
      return { ok: true, value }
    } catch (error) {
      const failure = error instanceof Failure
        ? error
        : isTransient(error) ? new Failure("unavailable", "Persistence is temporarily unavailable; retry the same request") : null
      if (!failure) {
        finish("internal_error")
        throw error
      }
      finish(failure.error.code)
      return { ok: false, error: failure.error }
    }
  }

  function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
    const parsed = schema.safeParse(value)
    if (!parsed.success) fail("invalid_input", "Invalid input", zodIssues(parsed.error))
    return parsed.data as z.output<S>
  }

  interface CheckedContent {
    format: DocumentFormat
    /** Media key → accepted MIME types of each use, including the SEO image. */
    media: Map<string, (readonly string[])[]>
  }

  async function validContent(content: Content): Promise<CheckedContent> {
    const issues: Issue[] = []
    let media = new Map<string, (readonly string[])[]>()
    if (registry) {
      const checked = await checkDocument(registry, content.document, limits)
      issues.push(...checked.issues)
      media = checked.media
    }
    if (blocks) issues.push(...await validateDocument(blocks, content))
    if (issues.length > 0) fail("invalid_input", "Document does not match the registered blocks", issues)
    const image = content.seo?.imageMediaKey
    if (image) media.set(image, [...(media.get(image) ?? []), options.seoImageTypes ?? ["image/*"]])
    if (media.size > limits.mediaPerRevision) fail("invalid_input", `More than ${limits.mediaPerRevision} media keys`)
    return { format: registry ? DOCUMENT_FORMAT : "host", media }
  }

  // Stored content belongs to the host. Reveal validation details only under a current grant.
  async function validateStored(ctx: Context, meter: Meter, checks: Check[], content: Content) {
    try { return await validContent(content) }
    catch (error) {
      if (!(error instanceof Failure) || error.error.code !== "invalid_input") throw error
      try { await authorized(ctx, meter, checks, async () => null) }
      catch (decision) {
        // Only a refusal hides the details; an unavailable policy stays retryable.
        if (decision instanceof Failure && decision.error.code === "access_denied") return fail("invalid_input", "Stored content is invalid")
        throw decision
      }
      throw error
    }
  }

  /** Media keys referenced by stored content, without validating it again (redeliveries return the stored result's keys). */
  async function mediaKeysOf(content: Content): Promise<string[]> {
    const keys = new Set(registry ? (await checkDocument(registry, content.document, limits)).media.keys() : [])
    if (content.seo?.imageMediaKey) keys.add(content.seo.imageMediaKey)
    return [...keys].sort()
  }

  const accepts = (types: readonly string[], mimeType: string) =>
    types.some(pattern => {
      const type = pattern.toLowerCase()
      return type.endsWith("/*") ? mimeType.toLowerCase().startsWith(type.slice(0, -1)) : type === mimeType.toLowerCase()
    })

  /** Inside the write transaction: every key must be registered in the organization with an accepted type. */
  async function verifyMedia(tx: StoreTransaction, org: string, checked: CheckedContent) {
    const keys = [...checked.media.keys()].sort()
    if (keys.length === 0) return keys
    const found = new Map((await tx.getMedia(org, keys)).map(record => [record.key, record]))
    const issues: Issue[] = []
    for (const key of keys) {
      const record = found.get(key)
      if (!record) issues.push({ path: "document", message: `Media key "${key}" is not registered` })
      else if (!checked.media.get(key)!.every(types => accepts(types, record.mimeType))) {
        issues.push({ path: "document", message: `Media key "${key}" has an unaccepted type ${record.mimeType}` })
      }
    }
    if (issues.length > 0) fail("invalid_input", "Media references are not valid", issues)
    return keys
  }

  /** Links the revision to its media and returns the keys, sorted, for the command result (R2). */
  async function attachMedia(tx: StoreTransaction, org: string, revisionId: string, checked: CheckedContent) {
    const keys = await verifyMedia(tx, org, checked)
    await tx.insertRevisionMedia(org, revisionId, keys)
    return keys
  }

  const actor = (ctx: Context): Principal => ({ type: "actor", id: ctx.actor.id, kind: ctx.actor.kind })

  function human(ctx: Context) {
    if (ctx.actor.kind !== "human" || ctx.delegationId !== undefined) {
      fail("access_denied", "This action requires an explicit human decision")
    }
  }

  /** Delegated executors only read their translation job (spec 002, rules 1 and 5). */
  function undelegated(ctx: Context) {
    if (ctx.delegationId !== undefined) fail("access_denied", "A delegated executor may only read its translation job")
  }

  function executor(ctx: Context, delegatorId: string, checks: Omit<Check, "principal">[]): Check[] {
    if (ctx.actor.kind !== "agent" || ctx.delegationId === undefined) fail("access_denied", "A delegated executor is required")
    const principals: Principal[] = [
      { type: "actor", id: delegatorId, kind: "human" },
      { type: "executor", id: ctx.actor.id },
      { type: "delegation", id: ctx.delegationId!, delegatorId, executorId: ctx.actor.id },
    ]
    return principals.flatMap(principal => checks.map(check => ({ ...check, principal })))
  }

  /**
   * Authorizes under the current policy version, then performs the work in a transaction
   * that holds that version with a shared lock. A revocation committed in between forces
   * a fresh decision; after the last attempt nothing is written.
   */
  async function authorized<T>(ctx: Context, meter: Meter, checks: Check[], work: (tx: StoreTransaction) => Promise<T>): Promise<T> {
    const organizationId = ctx.organizationId
    for (let attempt = 1; attempt <= POLICY_ATTEMPTS; attempt++) {
      meter.policyAttempts = attempt
      const version = await store.transaction(tx => tx.readPolicyVersion(organizationId))
      for (const check of checks) {
        const request: AuthorizationRequest = {
          organizationId, policyVersion: version, principal: check.principal, action: check.action, language: check.language,
          ...(check.postId !== undefined ? { postId: check.postId } : {}),
          ...(check.agentId !== undefined ? { agentId: check.agentId } : {}),
          ...(check.agentVersionId !== undefined ? { agentVersionId: check.agentVersionId } : {}),
          ...(check.runId !== undefined ? { runId: check.runId } : {}),
        }
        let allowed: boolean
        try {
          allowed = await policy.authorize(request)
        } catch {
          return fail("unavailable", "The access policy could not decide; retry")
        }
        if (!allowed) fail("access_denied", "Access denied")
      }
      await checkpoint("authorized")
      const outcome = await store.transaction(async tx => {
        const locked = await tx.lockPolicyVersion(organizationId)
        await checkpoint("policy.locked")
        if (locked !== version) return RETRY
        return { value: await work(tx) }
      })
      if (outcome !== RETRY) return outcome.value
    }
    return fail("unavailable", "Access policy changed during the request; retry")
  }

  const read = <T>(work: (tx: StoreTransaction) => Promise<T>) => store.transaction(work)

  /** Origin of a translated revision and whether its source moved on (D02: a signal only). */
  async function translationOf(tx: StoreTransaction, org: string, revision: RevisionRecord): Promise<VariantView["translation"]> {
    if (!revision.translatedFromLanguage || !revision.translatedFromRevisionId) return null
    const currentSource = await currentRevisionId(tx, org, revision.postId, revision.translatedFromLanguage)
    return {
      sourceLanguage: revision.translatedFromLanguage,
      sourceRevisionId: revision.translatedFromRevisionId,
      currentSourceRevisionId: currentSource,
      outdated: currentSource !== revision.translatedFromRevisionId,
    }
  }

  /** Per-item policy decisions for reads that filter instead of failing (alternates, listings). */
  async function decide(ctx: Context, checks: Check[]): Promise<boolean[]> {
    if (checks.length === 0) return []
    const policyVersion = await read(tx => tx.readPolicyVersion(ctx.organizationId))
    try {
      return await Promise.all(checks.map(async check =>
        (await policy.authorize({ organizationId: ctx.organizationId, policyVersion, ...check })) === true))
    } catch {
      return fail("unavailable", "The access policy could not decide; retry")
    }
  }

  async function currentRevisionId(tx: StoreTransaction, organizationId: string, postId: string, language: string) {
    return (await tx.getVariant(organizationId, postId, language))?.currentRevisionId ?? null
  }

  async function lockPost(tx: StoreTransaction, organizationId: string, postId: string, mode: "update" | "share") {
    if (!(await tx.lockPost(organizationId, postId, mode))) fail("not_found", "Post not found")
  }

  /** Locks and updates rows, so it runs before the first event of the transaction (lock rule). */
  const staleDependents = (tx: StoreTransaction, organizationId: string, postId: string, language: string) =>
    agentsStore
      ? (tx as AgentsStoreTransaction).staleDependentAgentProposals(organizationId, postId, language)
      : tx.staleDependentProposals(organizationId, postId, language)

  async function staledEvents(tx: StoreTransaction, organizationId: string, postId: string, language: string, proposalIds: string[]) {
    for (const proposalId of proposalIds) {
      if (agentsStore) {
        const record = await (tx as AgentsStoreTransaction).getAgentProposal(organizationId, proposalId, false)
        await tx.insertEvent(organizationId, {
          type: "proposal.staled", postId,
          data: { proposalId, language, kind: record?.kind ?? "translation", runId: record?.runId ?? null },
        })
      } else {
        await tx.insertEvent(organizationId, { type: "proposal.staled", postId, data: { proposalId, language } })
      }
    }
  }

  async function transition(tx: StoreTransaction, ctx: Context, ref: RevisionRef, from: RevisionState, to: RevisionState) {
    const org = ctx.organizationId
    await lockPost(tx, org, ref.postId, "update")
    if ((await currentRevisionId(tx, org, ref.postId, ref.language)) !== ref.revisionId) {
      fail("conflict", "The revision is not the current revision in this language")
    }
    const revision = await tx.getRevision(org, ref.revisionId)
    if (revision?.state !== from) fail("conflict", `Expected a ${from} revision`)
    await tx.setRevisionState(org, ref.revisionId, to)
    await tx.insertTransition(org, { revisionId: ref.revisionId, from, to, actorId: ctx.actor.id })
    await tx.insertEvent(org, {
      type: "revision.transitioned",
      postId: ref.postId,
      data: { revisionId: ref.revisionId, language: ref.language, from, to },
    })
    return { revisionId: ref.revisionId, state: to }
  }

  async function operationView(tx: StoreTransaction, org: string, operation: OperationRecord, created: boolean): Promise<OperationView> {
    const proposal = operation.proposalId ? await tx.getProposal(org, operation.proposalId, false) : null
    return {
      operationId: operation.id,
      status: operation.status,
      created,
      proposal: proposal ? { proposalId: proposal.id, state: proposal.state } : null,
    }
  }

  type FrozenRequest = z.output<typeof input.translation>

  async function openOperation(ctx: Context, meter: Meter, request: FrozenRequest, generation: string, regenerates: string | null) {
    const org = ctx.organizationId
    const checks: Check[] = [
      { principal: actor(ctx), action: "source.read", language: request.sourceLanguage, postId: request.postId },
      { principal: actor(ctx), action: "translation.request", language: request.targetLanguage, postId: request.postId },
    ]
    const keyHash = digest([org, ctx.actor.id, "translate", request.postId, request.sourceLanguage, request.sourceRevisionId,
      request.targetLanguage, request.agent.version, generation])
    const payloadHash = digest({
      targetBaseRevisionId: request.targetBaseRevisionId,
      agent: request.agent,
      options: request.options,
      limits: request.limits,
      regenerates,
    })
    const recover = async (tx: StoreTransaction, existing: OperationRecord) => {
      if (existing.payloadHash !== payloadHash) fail("key_conflict", "The same operation was requested with a different payload")
      return operationView(tx, org, existing, false)
    }
    return authorized(ctx, meter, checks, async tx => {
      const existing = await tx.findOperationByKey(org, keyHash)
      if (existing) return recover(tx, existing)
      await lockPost(tx, org, request.postId, "share")
      if ((await currentRevisionId(tx, org, request.postId, request.sourceLanguage)) !== request.sourceRevisionId) {
        fail("conflict", "The source revision is no longer current")
      }
      if ((await currentRevisionId(tx, org, request.postId, request.targetLanguage)) !== request.targetBaseRevisionId) {
        fail("conflict", "The target base revision is no longer current")
      }
      const operation: OperationRecord = {
        id: randomUUID(),
        keyHash,
        payloadHash,
        delegatorId: ctx.actor.id,
        postId: request.postId,
        sourceLanguage: request.sourceLanguage,
        sourceRevisionId: request.sourceRevisionId,
        targetLanguage: request.targetLanguage,
        targetBaseRevisionId: request.targetBaseRevisionId,
        agent: request.agent,
        options: request.options,
        limits: request.limits,
        generation,
        regeneratesOperationId: regenerates,
        status: "requested",
        proposalId: null,
      }
      await checkpoint("operation.before-insert")
      if (!(await tx.insertOperation(org, operation))) return recover(tx, (await tx.findOperationByKey(org, keyHash))!)
      await tx.insertEvent(org, {
        type: "translation.requested",
        postId: request.postId,
        data: { operationId: operation.id, sourceRevisionId: request.sourceRevisionId, targetLanguage: request.targetLanguage, regenerates },
      })
      return operationView(tx, org, operation, true)
    })
  }

  async function findOperation(ctx: Context, operationId: string) {
    return (await read(tx => tx.getOperation(ctx.organizationId, operationId, false))) ?? fail("not_found", "Operation not found")
  }

  const legacyProposalToAgent = (proposal: ProposalRecord): AgentProposalRecord => ({
    id: proposal.id, kind: "translation", operationId: proposal.operationId, postId: proposal.postId,
    sourceLanguage: proposal.sourceLanguage, sourceRevisionId: proposal.sourceRevisionId,
    targetLanguage: proposal.targetLanguage, targetBaseRevisionId: proposal.targetBaseRevisionId,
    agentVersion: proposal.agentVersion, agentId: null, agentVersionId: null, runId: null, toolCallId: null,
    executorId: proposal.executorId, state: proposal.state, mediaKeys: proposal.mediaKeys,
    result: proposal.result, usage: proposal.usage, decidedBy: proposal.decidedBy,
    acceptedRevisionId: proposal.acceptedRevisionId,
  })

  async function getProposalRecord(tx: StoreTransaction, organizationId: string, proposalId: string, lock: boolean): Promise<AgentProposalRecord | null> {
    if (agentsStore) return (tx as AgentsStoreTransaction).getAgentProposal(organizationId, proposalId, lock)
    const legacy = await tx.getProposal(organizationId, proposalId, lock)
    return legacy ? legacyProposalToAgent(legacy) : null
  }

  async function findProposal(ctx: Context, proposalId: string): Promise<AgentProposalRecord> {
    const record = await read(async tx => {
      if (agentsStore) return (tx as AgentsStoreTransaction).getAgentProposal(ctx.organizationId, proposalId, false)
      const legacy = await tx.getProposal(ctx.organizationId, proposalId, false)
      return legacy ? legacyProposalToAgent(legacy) : null
    })
    return record ?? fail("not_found", "Proposal not found")
  }

  const proposalView = (proposal: AgentProposalRecord): ProposalView => {
    const result = contentOf(proposal.result)
    if (proposal.kind === "translation") {
      return {
        proposalId: proposal.id, kind: "translation", operationId: proposal.operationId!,
        postId: proposal.postId, sourceLanguage: proposal.sourceLanguage!,
        sourceRevisionId: proposal.sourceRevisionId!, targetLanguage: proposal.targetLanguage,
        targetBaseRevisionId: proposal.targetBaseRevisionId, agentVersion: proposal.agentVersion,
        agentId: proposal.agentId, agentVersionId: proposal.agentVersionId, runId: proposal.runId,
        state: proposal.state, result, usage: proposal.usage, decidedBy: proposal.decidedBy,
        acceptedRevisionId: proposal.acceptedRevisionId,
      }
    }
    return {
      proposalId: proposal.id, kind: "revision", postId: proposal.postId,
      targetLanguage: proposal.targetLanguage, targetBaseRevisionId: proposal.targetBaseRevisionId,
      agentVersion: proposal.agentVersion, agentId: proposal.agentId, agentVersionId: proposal.agentVersionId,
      runId: proposal.runId!, state: proposal.state, result, usage: proposal.usage,
      decidedBy: proposal.decidedBy, acceptedRevisionId: proposal.acceptedRevisionId,
    }
  }

  const seoOf = (seo: Content["seo"]): Seo => ({ ...seo, noindex: seo?.noindex ?? false })

  const now = () => options.clock?.now() ?? new Date()

  async function publishable(tx: StoreTransaction, org: string, data: PublishInput) {
    if ((await currentRevisionId(tx, org, data.postId, data.language)) !== data.revisionId) {
      fail("conflict", "The revision is not the current revision in this language")
    }
    const revision = (await tx.getRevision(org, data.revisionId))!
    if (revision.state !== "approved") fail("conflict", "Only an approved revision can be published")
    const before = await tx.getPublication(org, data.postId, data.language)
    const previous = before?.revisionId ?? null
    if (previous !== data.expectedPublishedRevisionId) fail("conflict", "The publication changed since it was read")
    return { revision, before, previous }
  }

  // Caller owns the post lock. Defer events until the schedule, if any, is final.
  async function publishLocked(tx: StoreTransaction, org: string, data: PublishInput, actorId: string) {
    const { revision, before, previous } = await publishable(tx, org, data)
    const published = await tx.setPublication(org, {
      postId: data.postId, language: data.language, revisionId: data.revisionId, slug: revision.slug,
    }, actorId, previous)
    if (!published) fail("conflict", "The slug is already published by another post in this language")
    await tx.setRevisionState(org, data.revisionId, "published")
    await tx.insertTransition(org, { revisionId: data.revisionId, from: "approved", to: "published", actorId })
    return {
      type: "publication.published",
      postId: data.postId,
      data: {
        revisionId: data.revisionId, previousRevisionId: previous, language: data.language,
        slug: revision.slug, previousSlug: before?.slug ?? null,
      },
    }
  }

  type ScheduleRun =
    | { outcome: "executed" | "skipped" | "unavailable" }
    | { outcome: "failed"; failureCode: "access_denied" | "conflict" }

  async function runSchedule(candidate: ScheduleRecord, onPolicyAttempt: () => void): Promise<ScheduleRun> {
    const { organizationId: org, postId, language, actorId, id: scheduleId } = candidate
    for (let attempt = 0; attempt < POLICY_ATTEMPTS; attempt++) {
      const policyVersion = await read(tx => tx.readPolicyVersion(org))
      let allowed: boolean
      try {
        onPolicyAttempt()
        allowed = await policy.authorize({ organizationId: org, policyVersion, postId, language,
          principal: { type: "actor", kind: "human", id: actorId }, action: "publication.publish" })
      } catch { return { outcome: "unavailable" } }
      const outcome = await store.transaction<ScheduleRun | typeof RETRY>(async tx => {
        if (await tx.lockPolicyVersion(org) !== policyVersion) return RETRY
        await lockPost(tx, org, postId, "update")
        const row = await tx.getSchedule(org, scheduleId, "skip")
        if (!row || row.state !== "scheduled" || row.publishAt > now()) return { outcome: "skipped" as const }
        const data = { scheduleId, language, revisionId: row.revisionId }
        let event
        try {
          if (!allowed) fail("access_denied", "Access denied")
          event = await publishLocked(tx, org, row, actorId)
        } catch (error) {
          if (!(error instanceof Failure) || (error.error.code !== "access_denied" && error.error.code !== "conflict")) throw error
          const code = error.error.code === "access_denied" ? "access_denied" : "conflict"
          await tx.finishSchedule(org, scheduleId, "failed", code)
          await tx.insertEvent(org, { type: "schedule.failed", postId, data: { ...data, code } })
          return { outcome: "failed" as const, failureCode: code }
        }
        await tx.finishSchedule(org, scheduleId, "executed", null)
        await tx.insertEvent(org, event)
        await tx.insertEvent(org, { type: "schedule.executed", postId, data })
        return { outcome: "executed" as const }
      })
      if (outcome !== RETRY) return outcome
    }
    return { outcome: "unavailable" }
  }

  const contentOf = (record: Content): Content & { seo: Seo; terms: TermAssignment } => ({
    title: record.title,
    slug: record.slug,
    excerpt: record.excerpt,
    metadata: record.metadata,
    document: record.document,
    seo: seoOf(record.seo),
    terms: { categories: [...(record.terms?.categories ?? [])], tags: [...(record.terms?.tags ?? [])] },
  })

  /** A category can go under `parentId` without a cycle and within `termDepth` levels; tags have no parent. */
  async function placeable(tx: StoreTransaction, org: string, kind: TermKind, termId: string | null, parentId: string) {
    const invalid = (message: string) => fail("invalid_input", message, [{ path: "parentId", message }])
    if (kind !== "category") return invalid("Only categories have a parent")
    const [parent] = await tx.getTerms(org, [parentId])
    if (!parent || parent.kind !== "category") return invalid("Parent category not found")
    if (parent.archived) return invalid("Archived categories cannot receive children")
    const ancestors = await tx.termAncestors(org, parentId)
    if (termId && ancestors.includes(termId)) return invalid("A category cannot be moved under itself or its descendants")
    const height = termId ? await tx.termHeight(org, termId) : 0
    if (ancestors.length + height + 1 > limits.termDepth) return invalid(`Categories are at most ${limits.termDepth} levels deep`)
  }

  /** Assigned terms localized in a language, categories first, in assignment order. */
  async function taxonomyOf(tx: StoreTransaction, org: string, assigned: TermAssignment, language: string) {
    const ids = [...assigned.categories, ...assigned.tags]
    const localized = new Map((await tx.getTermLocalizations(org, ids, language)).map(term => [term.termId, term]))
    return ids.flatMap(termId => {
      const term = localized.get(termId)
      return term ? [{ termId, kind: term.kind, name: term.name, slug: term.slug }] : []
    })
  }

  /** Inside the write transaction: assigned terms exist in the organization, are active and have the right kind. */
  async function verifyTerms(tx: StoreTransaction, org: string, assigned: Content["terms"]) {
    const wanted = [
      ...(assigned?.categories ?? []).map((termId, index) => ({ termId, kind: "category" as const, path: `terms.categories.${index}` })),
      ...(assigned?.tags ?? []).map((termId, index) => ({ termId, kind: "tag" as const, path: `terms.tags.${index}` })),
    ]
    if (wanted.length === 0) return
    parse(input.content.shape.terms, assigned)
    await tx.lockTaxonomy(org)
    const found = new Map((await tx.getTerms(org, wanted.map(term => term.termId))).map(term => [term.id, term]))
    const issues: Issue[] = []
    for (const { termId, kind, path } of wanted) {
      const term = found.get(termId)
      if (!term) issues.push({ path, message: "Term not found" })
      else if (term.kind !== kind) issues.push({ path, message: `Term is a ${term.kind}` })
      else if (term.archived) issues.push({ path, message: "Archived terms cannot be assigned" })
    }
    if (issues.length > 0) fail("invalid_input", "Terms are not valid", issues)
  }

  async function copyDraft(ctx: Context, meter: Meter, data: RestoreInput, sourceRevisionId?: string) {
    human(ctx)
    const org = ctx.organizationId
    // Revision content is immutable, so it can be read and validated before the write transaction.
    const source = await read(tx => tx.getRevision(org, data.revisionId))
    if (!source || source.postId !== data.postId || source.language !== data.language) {
      return fail("not_found", "Revision not found in this post and language")
    }
    const restored = contentOf(source)
    const check: Check = { principal: actor(ctx), action: "revision.edit", language: data.language, postId: data.postId }
    const checked = await validateStored(ctx, meter, [check], restored)
    return authorized(ctx, meter, [check], async tx => {
      await lockPost(tx, org, data.postId, "update")
      if ((await currentRevisionId(tx, org, data.postId, data.language)) !== data.expectedRevisionId) {
        fail("conflict", "The revision changed since it was read; compare and resubmit")
      }
      if (sourceRevisionId && (!source.translatedFromLanguage || source.translatedFromRevisionId === sourceRevisionId
        || await currentRevisionId(tx, org, data.postId, source.translatedFromLanguage) !== sourceRevisionId)) {
        fail("conflict", "Expected an outdated translation and its current source")
      }
      await verifyTerms(tx, org, restored.terms)
      const revisionId = randomUUID()
      await tx.insertRevision(org, {
        id: revisionId, postId: data.postId, language: data.language, state: "draft",
        parentRevisionId: data.expectedRevisionId, authorId: ctx.actor.id, ...restored,
        translatedFromLanguage: source.translatedFromLanguage, translatedFromRevisionId: sourceRevisionId ?? source.translatedFromRevisionId,
        proposalId: null, documentFormat: checked.format, restoredFromRevisionId: sourceRevisionId ? null : source.id,
      })
      const mediaKeys = await attachMedia(tx, org, revisionId, checked)
      await tx.setCurrentRevision(org, data.postId, data.language, revisionId)
      await tx.insertTransition(org, { revisionId, from: null, to: "draft", actorId: ctx.actor.id })
      const staled = await staleDependents(tx, org, data.postId, data.language)
      await tx.insertEvent(org, {
        type: "revision.saved", postId: data.postId,
        data: { revisionId, language: data.language, ...(sourceRevisionId ? { sourceRevisionId } : { restoredFromRevisionId: source.id }) },
      })
      await staledEvents(tx, org, data.postId, data.language, staled)
      return { revisionId, mediaKeys }
    })
  }

  const periodOf = (date: Date) => date.toISOString().slice(0, 7)
  const validPeriod = (period: string) => {
    if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(period)) return false
    const year = Number(period.slice(0, 4))
    return year >= 1 && year <= 9999
  }
  const budgetInt = (value: number | null | undefined, path: string, allowNull: boolean): number | null => {
    if (value === null || value === undefined) {
      if (allowNull) return null
      return fail("invalid_input", "Budget total is missing", [{ path, message: "Expected a safe integer" }])
    }
    const converted = safeNumberOrNull(value)
    if (converted === null) return fail("invalid_input", "Budget value is outside the safe integer range", [{ path, message: "Out of safe range" }])
    return converted
  }
  const budgetView = (agentId: string | null, period: string, limitMicros: number | null | undefined, settledMicros: number | undefined, reservedMicros: number | undefined) => ({
    agentId,
    period,
    limitMicros: budgetInt(limitMicros, "limitMicros", true),
    settledMicros: budgetInt(settledMicros, "settledMicros", false)!,
    reservedMicros: budgetInt(reservedMicros, "reservedMicros", false)!,
  })

  function parsePrefixed<S extends z.ZodType>(schema: S, value: unknown, prefix: string): z.output<S> {
    const parsed = schema.safeParse(value)
    if (!parsed.success) {
      fail("invalid_input", "Invalid input", zodIssues(parsed.error).map(issue => ({
        path: prefix ? (issue.path ? `${prefix}.${issue.path}` : prefix) : issue.path,
        message: issue.message,
      })))
    }
    return parsed.data as z.output<S>
  }

  type RunScopeColumns = Pick<RunRecord, "taskKind" | "postId" | "sourceLanguage" | "targetLanguage" | "readLanguages">
  type RunIdFields = Pick<Check, "agentId" | "agentVersionId" | "runId">
  function runIdFields(run: Pick<RunRecord, "id" | "agentId" | "agentVersionId">): RunIdFields {
    return { agentId: run.agentId, agentVersionId: run.agentVersionId, runId: run.id }
  }
  function runScope(run: Pick<RunRecord, "taskKind" | "postId" | "sourceLanguage" | "targetLanguage" | "readLanguages">): RunScopeColumns {
    return {
      taskKind: run.taskKind, postId: run.postId, sourceLanguage: run.sourceLanguage,
      targetLanguage: run.targetLanguage, readLanguages: run.readLanguages,
    }
  }
  function taskReadChecks(principal: Principal, scope: RunScopeColumns, ids: RunIdFields = {}): Check[] {
    if (scope.taskKind === "revision") {
      return scope.readLanguages.map(language => ({
        principal, action: "revision.read", language, postId: scope.postId, ...ids,
      }))
    }
    return [
      { principal, action: "source.read", language: scope.sourceLanguage!, postId: scope.postId, ...ids },
      { principal, action: "revision.read", language: scope.targetLanguage, postId: scope.postId, ...ids },
    ]
  }
  function startRunChecks(principal: Principal, scope: RunScopeColumns, ids: RunIdFields): Check[] {
    if (scope.taskKind === "revision") {
      return [
        { principal, action: "agent.run", language: scope.targetLanguage, postId: scope.postId, ...ids },
        { principal, action: "revision.edit", language: scope.targetLanguage, postId: scope.postId, ...ids },
        ...taskReadChecks(principal, scope, ids),
      ]
    }
    return [
      { principal, action: "agent.run", language: scope.targetLanguage, postId: scope.postId, ...ids },
      { principal, action: "translation.request", language: scope.targetLanguage, postId: scope.postId, ...ids },
      { principal, action: "source.read", language: scope.sourceLanguage!, postId: scope.postId, ...ids },
    ]
  }

  function normalizeTaskInfo(rawTask: unknown): { taskInput: JsonObject; scope: RunScopeColumns } {
    const parsed = parsePrefixed(input.runTask, rawTask, "task")
    if (jsonBytes(parsed) > 16_384) fail("invalid_input", "Task input is too large", [{ path: "task", message: "Task input is limited to 16 KiB" }])
    if (parsed.kind === "revision") {
      const readLanguages = [...(parsed.readLanguages ?? [parsed.targetLanguage])]
      if (new Set(readLanguages).size !== readLanguages.length || !readLanguages.includes(parsed.targetLanguage)) {
        fail("invalid_input", "Invalid task read languages", [{ path: "task.readLanguages", message: "Use unique enabled languages including the target" }])
      }
      return {
        taskInput: parsed as unknown as JsonObject,
        scope: { taskKind: "revision", postId: parsed.postId, sourceLanguage: null, targetLanguage: parsed.targetLanguage, readLanguages },
      }
    }
    return {
      taskInput: parsed as unknown as JsonObject,
      scope: {
        taskKind: "translation", postId: parsed.postId, sourceLanguage: parsed.sourceLanguage,
        targetLanguage: parsed.targetLanguage, readLanguages: [parsed.sourceLanguage, parsed.targetLanguage],
      },
    }
  }

  function resolveRunLimits(versionLimits: JsonObject, overrideRaw: unknown): Record<string, number> {
    const base: Record<string, number> = {}
    const defaults = AGENT_DEFAULTS as unknown as Record<string, number>
    for (const key of INHERIT_LIMIT_KEYS) {
      const value = versionLimits[key]
      base[key] = typeof value === "number" && Number.isSafeInteger(value) ? value : defaults[key]!
    }
    if (overrideRaw !== undefined) {
      if (typeof overrideRaw !== "object" || overrideRaw === null || Array.isArray(overrideRaw)) {
        fail("invalid_input", "Invalid limits", [{ path: "limits", message: "Expected an object" }])
      }
      for (const key of Object.keys(overrideRaw as Record<string, unknown>)) {
        if (!(INHERIT_LIMIT_KEYS as readonly string[]).includes(key)) {
          fail("invalid_input", `Limits.${key} is not accepted on a run`, [{ path: `limits.${key}`, message: "Not inheritable" }])
        }
      }
      const override = parsePrefixed(input.runLimits, overrideRaw, "limits") as Record<string, number | undefined>
      for (const [key, value] of Object.entries(override)) {
        if (value === undefined) continue
        if (value > base[key]!) fail("invalid_input", `Limits.${key} exceeds the version limit`, [{ path: `limits.${key}`, message: "Value exceeds the agent version limit" }])
        base[key] = value
      }
    }
    if (base.maxOutputTokens! > agentLimits.maxTokensPerStep) {
      fail("invalid_input", "Limits.maxOutputTokens exceeds the instance ceiling", [{ path: "limits.maxOutputTokens", message: "Exceeds maxTokensPerStep" }])
    }
    if (base.maxRunAgeMs! < base.timeoutMs! || base.maxRunAgeMs! < base.approvalMs!) {
      fail("invalid_input", "Limits.maxRunAgeMs must be at least timeoutMs and approvalMs", [{ path: "limits.maxRunAgeMs", message: "Too small" }])
    }
    return base
  }

  function runAggregates(steps: RunStepRecord[]) {
    let inputTokens = 0
    let outputTokens = 0
    let hasUsage = false
    let cost = 0n
    let costUnsafe = false
    for (const step of steps) {
      if (step.inputTokens !== null || step.outputTokens !== null) {
        hasUsage = true
        inputTokens += step.inputTokens ?? 0
        outputTokens += step.outputTokens ?? 0
      }
      if (step.costMicros !== null) {
        const safe = safeNumberOrNull(step.costMicros)
        if (safe === null) costUnsafe = true
        else cost += BigInt(safe)
      }
    }
    return {
      usage: hasUsage ? { inputTokens, outputTokens } : null,
      costMicros: costUnsafe || cost > MAX_SAFE_BIGINT ? null : Number(cost),
    }
  }
  function stepView(step: RunStepRecord) {
    const hasTokens = step.inputTokens !== null || step.outputTokens !== null
    return {
      stepIndex: step.stepIndex,
      attempt: step.attempt,
      reservedMicros: safeNumberOrNull(step.reservedMicros) ?? 0,
      costMicros: step.costMicros === null ? null : safeNumberOrNull(step.costMicros),
      usage: hasTokens ? { inputTokens: step.inputTokens ?? 0, outputTokens: step.outputTokens ?? 0 } : null,
      durationMs: step.durationMs === null ? null : safeNumberOrNull(step.durationMs),
      finishReason: step.finishReason,
      settledAt: step.settledAt,
    }
  }
  function attemptView(attempt: RunAttemptRecord) {
    return {
      attempt: attempt.attempt,
      executorId: attempt.executorId,
      claimedAt: attempt.claimedAt,
      leaseExpiresAt: attempt.leaseExpiresAt,
      doneAt: attempt.endedAt,
      endReason: attempt.endReason,
    }
  }

  async function validateTaskForRun(tx: StoreTransaction, org: string, scope: RunScopeColumns, taskInput: JsonObject) {
    await lockPost(tx, org, scope.postId, "share")
    const task = taskInput as Record<string, unknown>
    const check = async (revisionId: unknown, language: string | null, path: string) => {
      if (revisionId === null || revisionId === undefined) return
      const revision = await tx.getRevision(org, String(revisionId))
      if (!revision || revision.postId !== scope.postId || revision.language !== language) {
        fail("invalid_input", "Invalid task revision", [{ path, message: "Revision does not belong to the post and language" }])
      }
    }
    if (scope.taskKind === "revision") {
      await check(task.baseRevisionId, scope.targetLanguage, "task.baseRevisionId")
    } else {
      await check(task.sourceRevisionId, scope.sourceLanguage, "task.sourceRevisionId")
      await check(task.targetBaseRevisionId, scope.targetLanguage, "task.targetBaseRevisionId")
    }
  }

  const isFinalRunState = (state: RunRecord["state"] | string) =>
    state === "succeeded" || state === "failed" || state === "cancelled"
  const retentionLeaseMs = () => Math.min(agentLimits.leaseMs, 60_000)
  const newAttemptExpiry = (nowDate: Date) => new Date(nowDate.getTime() + retentionLeaseMs())

  async function claimRetentionAttempt(
    atx: AgentsStoreTransaction, org: string, runId: string, decisionId: string, nowDate: Date,
  ): Promise<
    | { kind: "active"; attempt: import("./agents/contracts.ts").RetentionAttemptRecord }
    | { kind: "attempt"; attempt: import("./agents/contracts.ts").RetentionAttemptRecord; token: string }
  > {
    const current = await atx.getCurrentRetentionAttempt(org, runId, true)
    if (current && current.attemptExpiresAt.getTime() > nowDate.getTime()) return { kind: "active", attempt: current }
    if (current) await atx.supersedeRetentionAttempt(org, current.attemptId, nowDate)
    const token = randomUUID()
    const attemptNumber = (await atx.getLatestRetentionAttemptNumber(org, runId)) + 1
    const attempt = {
      attemptId: randomUUID(), runId, decisionId, attempt: attemptNumber, tokenHash: digest(token),
      claimedAt: nowDate, attemptExpiresAt: newAttemptExpiry(nowDate), supersededAt: null, doneAt: null,
    }
    await atx.insertRetentionAttempt(org, attempt)
    return { kind: "attempt", attempt, token }
  }

  async function prepareRetention(
    atx: AgentsStoreTransaction, org: string, run: RunRecord,
    optionsForDecision: { trigger: "manual" | "automatic"; actorId: string | null; policyVersion: number; nowDate: Date },
  ): Promise<
    | { kind: "completed"; decision: RetentionDecisionRecord }
    | { kind: "active"; decision: RetentionDecisionRecord; attempt: import("./agents/contracts.ts").RetentionAttemptRecord }
    | { kind: "attempt"; decision: RetentionDecisionRecord; attempt: import("./agents/contracts.ts").RetentionAttemptRecord; token: string }
  > {
    const existing = await atx.getRetentionDecision(org, run.id, false)
    if (existing) {
      const decision = (await atx.getRetentionDecision(org, run.id, true))!
      if (decision.state === "completed") return { kind: "completed", decision }
      const claimed = await claimRetentionAttempt(atx, org, run.id, decision.decisionId, optionsForDecision.nowDate)
      if (claimed.kind === "active") return { kind: "active", decision, attempt: claimed.attempt }
      return { kind: "attempt", decision, attempt: claimed.attempt, token: claimed.token }
    }
    const memory = await atx.getRunMemory(org, run.id, true)
    let removeRequired = false
    let fenceEpoch: number | null = null
    if (memory?.required) {
      removeRequired = true
      fenceEpoch = await atx.sealRunMemory(org, run.id)
    }
    const decision: RetentionDecisionRecord = {
      decisionId: randomUUID(), runId: run.id, trigger: optionsForDecision.trigger,
      actorId: optionsForDecision.actorId, policyVersion: optionsForDecision.policyVersion,
      decidedAt: optionsForDecision.nowDate, removeRequired, fenceEpoch,
      removeConfirmedAt: null, state: "authorized", completedAt: null,
    }
    await atx.insertRetentionDecision(org, decision)
    const claimed = await claimRetentionAttempt(atx, org, run.id, decision.decisionId, optionsForDecision.nowDate)
    if (claimed.kind === "active") return { kind: "active", decision, attempt: claimed.attempt }
    return { kind: "attempt", decision, attempt: claimed.attempt, token: claimed.token }
  }

  async function removeRetentionMemory(org: string, runId: string, decision: RetentionDecisionRecord): Promise<boolean> {
    if (!decision.removeRequired || decision.removeConfirmedAt !== null) return true
    if (decision.fenceEpoch === null) return false
    const memory = options.agents?.memory
    if (!memory) return false
    try {
      await memory.remove({ organizationId: org, runId, fenceEpoch: decision.fenceEpoch })
      return true
    } catch {
      return false
    }
  }

  async function confirmRetentionStep(
    org: string, runId: string, decisionId: string, token: string,
  ): Promise<"confirmed" | "superseded" | "not-needed"> {
    return store.transaction(async tx => {
      const atx = tx as AgentsStoreTransaction
      const run = await atx.getRun(org, runId, "update")
      if (!run) return "superseded"
      const decision = await atx.getRetentionDecision(org, runId, true)
      if (!decision || decision.decisionId !== decisionId || decision.state !== "authorized") return "superseded"
      const current = await atx.getCurrentRetentionAttempt(org, runId, true)
      if (!current || current.tokenHash !== digest(token) || current.decisionId !== decisionId) return "superseded"
      if (!decision.removeRequired || decision.removeConfirmedAt !== null) return "not-needed"
      await atx.confirmRetentionRemoval(org, decisionId)
      return "confirmed"
    })
  }

  async function finalizeRetentionStep(
    org: string, runId: string, decisionId: string, token: string, nowDate: Date,
  ): Promise<"purged" | "alreadyPurged" | "superseded"> {
    return store.transaction(async tx => {
      const atx = tx as AgentsStoreTransaction
      const run = await atx.getRun(org, runId, "update")
      if (!run) return "superseded"
      if (run.purgedAt !== null) return "alreadyPurged"
      const decision = await atx.getRetentionDecision(org, runId, true)
      if (!decision || decision.decisionId !== decisionId) return "superseded"
      if (decision.state === "completed") return "alreadyPurged"
      if (decision.removeRequired && decision.removeConfirmedAt === null) return "superseded"
      if (!isFinalRunState(run.state)) return "superseded"
      const current = await atx.getCurrentRetentionAttempt(org, runId, true)
      if (!current || current.tokenHash !== digest(token) || current.decisionId !== decisionId) return "superseded"
      await atx.listRunApprovals(org, runId, true)
      await atx.clearRunApprovalArguments(org, runId)
      await atx.markRunPurged(org, runId, nowDate)
      await atx.completeRetentionAttempt(org, current.attemptId, nowDate)
      await atx.completeRetentionDecision(org, decisionId)
      await tx.insertEvent(org, { type: "run.purged", postId: null, data: { runId } })
      return "purged"
    })
  }

  async function runRetentionAfterAttempt(
    org: string, runId: string, decision: RetentionDecisionRecord, token: string, nowDate: Date,
  ): Promise<"purged" | "alreadyPurged" | "unavailable" | "superseded"> {
    if (decision.removeRequired && decision.removeConfirmedAt === null) {
      const removed = await removeRetentionMemory(org, runId, decision)
      if (!removed) return "unavailable"
      const confirmed = await confirmRetentionStep(org, runId, decision.decisionId, token)
      if (confirmed === "superseded") return "superseded"
    }
    const finalized = await finalizeRetentionStep(org, runId, decision.decisionId, token, nowDate)
    return finalized
  }

  async function settleOrphanSteps(
    tx: StoreTransaction, org: string, run: RunRecord, steps: RunStepRecord[], nowDate: Date,
  ) {
    if (steps.length === 0) return
    const atx = tx as AgentsStoreTransaction
    const periods = [...new Set(steps.map(step => periodOf(step.createdAt)))].sort()
    await atx.lockBudgetScope(org, run.agentId)
    const agentPeriods = new Map<string, BudgetPeriodRecord>()
    for (const period of periods) {
      const row = await atx.getBudgetPeriod(org, run.agentId, period, true)
      if (row) agentPeriods.set(period, row)
    }
    await atx.lockBudgetScope(org, null)
    const orgPeriods = new Map<string, BudgetPeriodRecord>()
    for (const period of periods) {
      const row = await atx.getBudgetPeriod(org, null, period, true)
      if (row) orgPeriods.set(period, row)
    }
    const apply = async (map: Map<string, BudgetPeriodRecord>, agentId: string | null, period: string, reserved: number) => {
      const row = map.get(period)
      if (!row) return
      const reservedMicros = budgetInt(row.reservedMicros, "reservedMicros", false)!
      const settledMicros = budgetInt(row.settledMicros, "settledMicros", false)!
      const releaseAmount = Math.min(reservedMicros, reserved)
      const total = BigInt(settledMicros) + BigInt(reserved)
      if (total > BigInt(MAX_PERIOD_MICROS) || total > MAX_SAFE_BIGINT) return fail("unavailable", "The budget period total overflowed")
      await atx.updateBudgetPeriod(org, row.id, { reservedMicros: reservedMicros - releaseAmount, settledMicros: Number(total) })
      if (releaseAmount > 0) await atx.insertBudgetLedger(org, { agentId, period, runId: run.id, kind: "release", amountMicros: -releaseAmount })
      await atx.insertBudgetLedger(org, { agentId, period, runId: run.id, kind: "settle", amountMicros: reserved })
      map.set(period, { ...row, reservedMicros: reservedMicros - releaseAmount, settledMicros: Number(total) })
    }
    for (const step of steps) {
      const reserved = budgetInt(step.reservedMicros, "reservedMicros", false)!
      const settled = await atx.settleRunStep(org, run.id, step.stepIndex, {
        costMicros: reserved, inputTokens: null, outputTokens: null, durationMs: null, finishReason: null, settledAt: nowDate,
      })
      if (!settled) continue
      const period = periodOf(step.createdAt)
      await apply(agentPeriods, run.agentId, period, reserved)
      await apply(orgPeriods, null, period, reserved)
    }
  }

  function activeMsAt(run: RunRecord, at: Date) {
    const extra = run.state === "running" && run.activeSince !== null
      ? Math.max(0, at.getTime() - run.activeSince.getTime())
      : 0
    return run.activeMs + extra
  }

  async function cancelPendingWithCalls(atx: AgentsStoreTransaction, org: string, runId: string) {
    const pending = (await atx.listRunApprovals(org, runId, true)).filter(approval => approval.state === "pending")
    for (const approval of pending) {
      await atx.updateRunToolCall(org, runId, approval.toolCallId, { situation: "cancelled" })
    }
    return atx.cancelPendingApprovals(org, runId)
  }

  type RetentionItemOutcome = "purged" | "deferred" | "skipped" | "unavailable"
  async function processRetentionItem(org: string, runId: string, nowDate: Date): Promise<RetentionItemOutcome> {
    const prepared = await store.transaction(async tx => {
      const atx = tx as AgentsStoreTransaction
      await atx.lockPolicyVersion(org) // shared lock only for global ordering (exception iv)
      const policyVersion = await tx.readPolicyVersion(org)
      const run = await atx.getRun(org, runId, "update")
      if (!run || !isFinalRunState(run.state) || run.purgedAt !== null) return { kind: "skipped" as const }
      const existing = await atx.getRetentionDecision(org, runId, false)
      if (existing) {
        if (existing.state === "completed") return { kind: "skipped" as const }
        const result = await prepareRetention(atx, org, run, { trigger: "automatic", actorId: null, policyVersion, nowDate })
        return { kind: "prepared" as const, result }
      }
      if (!run.endedAt || run.endedAt.getTime() + agentLimits.retentionDays * 86_400_000 > nowDate.getTime()) {
        return { kind: "skipped" as const }
      }
      const result = await prepareRetention(atx, org, run, { trigger: "automatic", actorId: null, policyVersion, nowDate })
      return { kind: "prepared" as const, result }
    })
    if (prepared.kind === "skipped") return "skipped"
    if (prepared.result.kind === "completed") return "skipped"
    if (prepared.result.decision.removeRequired && prepared.result.decision.removeConfirmedAt === null && !options.agents?.memory) {
      return "unavailable" // never deferred by an absent host memory port
    }
    if (prepared.result.kind === "active") return "deferred"
    const outcome = await runRetentionAfterAttempt(org, runId, prepared.result.decision, prepared.result.token, nowDate)
    if (outcome === "purged") return "purged"
    if (outcome === "alreadyPurged") return "skipped"
    return "unavailable"
  }

  type ReapItemOutcome = "processed" | "skipped" | "unavailable"
  async function reapRunItem(org: string, candidate: { id: string; agentId: string }, nowDate: Date): Promise<ReapItemOutcome> {
    return store.transaction(async tx => {
      const atx = tx as AgentsStoreTransaction
      await atx.lockPolicyVersion(org) // shared lock only for global ordering (exception vii)
      const agent = await atx.lockAgent(org, candidate.agentId, "share")
      const run = await atx.getRun(org, candidate.id, "update")
      if (!run || isFinalRunState(run.state)) return "skipped"
      const approvals = await atx.listRunApprovals(org, run.id, true)
      const steps = await atx.listRunSteps(org, run.id, true)
      const limits = run.limits as Record<string, unknown>
      const maxAgeMs = typeof limits.maxRunAgeMs === "number" ? limits.maxRunAgeMs : agentLimits.maxRunAgeMs
      const timeoutMs = typeof limits.timeoutMs === "number" ? limits.timeoutMs : agentLimits.timeoutMs
      const maxAttempts = typeof limits.maxAttempts === "number" ? limits.maxAttempts : agentLimits.maxAttempts
      const activeMs = activeMsAt(run, nowDate)
      const maxAgeExpired = nowDate.getTime() - run.createdAt.getTime() >= maxAgeMs
      const deadlineExpired = activeMs >= timeoutMs
      const terminalReason: string | null = maxAgeExpired ? "max_age" : deadlineExpired ? "deadline" : null
      const archived = agent?.state === "archived"
      const leaseExpired = run.state === "running"
        && (run.leaseExpiresAt === null || run.leaseExpiresAt.getTime() <= nowDate.getTime())
      const openSteps = steps.filter(step => step.settledAt === null)
      const orphanSteps = openSteps.filter(step => leaseExpired || run.state !== "running" || step.attempt !== run.currentAttempt)

      const terminate = async (reason: string) => {
        const pending = approvals.filter(approval => approval.state === "pending")
        for (const approval of pending) {
          await atx.updateRunToolCall(org, run.id, approval.toolCallId, { situation: "cancelled" })
        }
        await atx.cancelPendingApprovals(org, run.id)
        if (run.currentAttempt > 0) await atx.endRunAttempt(org, run.id, run.currentAttempt, nowDate, reason)
        await settleOrphanSteps(tx, org, run, openSteps, nowDate)
        await atx.updateRun(org, run.id, {
          state: "failed", endReason: reason, endedAt: nowDate, activeMs, activeSince: null,
          leaseHash: null, leaseExpiresAt: null,
        })
        await tx.insertEvent(org, { type: "run.failed", postId: null, data: { runId: run.id, endReason: reason } })
      }

      if (terminalReason !== null) {
        await terminate(terminalReason)
        return "processed"
      }
      if (archived && (run.state === "queued" || run.state === "awaiting_approval")) {
        await terminate("agent_archived")
        return "processed"
      }

      const events: { type: string; data: Record<string, string | number | boolean | null> }[] = []
      const pending = approvals.filter(approval => approval.state === "pending")
      const expiring = pending.filter(approval => approval.expiresAt !== null && approval.expiresAt.getTime() <= nowDate.getTime())
      for (const approval of expiring) {
        await atx.decideApproval(org, approval.id, "expired", null, nowDate)
        await atx.updateRunToolCall(org, run.id, approval.toolCallId, { situation: "expired" })
        events.push({ type: "approval.expired", data: { approvalId: approval.id, runId: run.id } })
      }
      const remainingPending = pending.filter(approval => !expiring.includes(approval))
      let changed = expiring.length > 0

      if (leaseExpired) {
        if (openSteps.length > 0) await settleOrphanSteps(tx, org, run, openSteps, nowDate)
        if (run.currentAttempt >= maxAttempts) {
          for (const approval of remainingPending) {
            await atx.updateRunToolCall(org, run.id, approval.toolCallId, { situation: "cancelled" })
          }
          await atx.cancelPendingApprovals(org, run.id)
          if (run.currentAttempt > 0) await atx.endRunAttempt(org, run.id, run.currentAttempt, nowDate, "attempts_exhausted")
          await atx.updateRun(org, run.id, {
            state: "failed", endReason: "attempts_exhausted", endedAt: nowDate, activeMs, activeSince: null,
            leaseHash: null, leaseExpiresAt: null,
          })
          events.push({ type: "run.failed", data: { runId: run.id, endReason: "attempts_exhausted" } })
          for (const event of events) await tx.insertEvent(org, { type: event.type, postId: null, data: event.data })
          return "processed"
        }
        if (run.currentAttempt > 0) await atx.endRunAttempt(org, run.id, run.currentAttempt, nowDate, null)
        const target = remainingPending.length > 0 ? "awaiting_approval" : "queued"
        await atx.updateRun(org, run.id, {
          state: target, endReason: null, activeMs, activeSince: null, leaseHash: null, leaseExpiresAt: null,
        })
        events.push(target === "awaiting_approval"
          ? { type: "run.awaiting_approval", data: { runId: run.id } }
          : { type: "run.queued", data: { runId: run.id } })
        for (const event of events) await tx.insertEvent(org, { type: event.type, postId: null, data: event.data })
        return "processed"
      }

      if (orphanSteps.length > 0) {
        await settleOrphanSteps(tx, org, run, orphanSteps, nowDate)
        changed = true
      }
      if (run.state === "awaiting_approval" && remainingPending.length === 0) {
        await atx.updateRun(org, run.id, { state: "queued", endReason: null, leaseHash: null, leaseExpiresAt: null })
        events.push({ type: "run.queued", data: { runId: run.id } })
        changed = true
      }
      for (const event of events) await tx.insertEvent(org, { type: event.type, postId: null, data: event.data })
      return changed ? "processed" : "skipped"
    })
  }

  return {
    createPost: (ctx, raw) => command("createPost", ctx, async meter => {
      const data = parse(input.createPost, raw)
      const checked = await validContent(data)
      human(ctx)
      const org = ctx.organizationId
      return authorized(ctx, meter, [{ principal: actor(ctx), action: "post.create", language: data.language }], async tx => {
        const postId = randomUUID()
        const revisionId = randomUUID()
        await verifyTerms(tx, org, data.terms)
        await tx.insertPost(org, postId, ctx.actor.id)
        await tx.insertRevision(org, {
          id: revisionId, postId, language: data.language, state: "draft", parentRevisionId: null, authorId: ctx.actor.id,
          ...contentOf(data), translatedFromLanguage: null, translatedFromRevisionId: null, proposalId: null,
          documentFormat: checked.format, restoredFromRevisionId: null,
        })
        const mediaKeys = await attachMedia(tx, org, revisionId, checked)
        await tx.setCurrentRevision(org, postId, data.language, revisionId)
        await tx.insertTransition(org, { revisionId, from: null, to: "draft", actorId: ctx.actor.id })
        await tx.insertEvent(org, { type: "revision.saved", postId, data: { revisionId, language: data.language } })
        return { postId, revisionId, mediaKeys }
      })
    }),

    saveDraft: (ctx, raw) => command("saveDraft", ctx, async meter => {
      const data = parse(input.saveDraft, raw)
      const checked = await validContent(data)
      human(ctx)
      const org = ctx.organizationId
      const check: Check = { principal: actor(ctx), action: "revision.edit", language: data.language, postId: data.postId }
      return authorized(ctx, meter, [check], async tx => {
        await lockPost(tx, org, data.postId, "update")
        if ((await currentRevisionId(tx, org, data.postId, data.language)) !== data.expectedRevisionId) {
          fail("conflict", "The revision changed since it was read; compare and resubmit")
        }
        const parent = data.expectedRevisionId ? await tx.getRevision(org, data.expectedRevisionId) : null
        await verifyTerms(tx, org, data.terms)
        const revisionId = randomUUID()
        await tx.insertRevision(org, {
          id: revisionId, postId: data.postId, language: data.language, state: "draft",
          parentRevisionId: data.expectedRevisionId, authorId: ctx.actor.id, ...contentOf(data),
          translatedFromLanguage: parent?.translatedFromLanguage ?? null,
          translatedFromRevisionId: parent?.translatedFromRevisionId ?? null,
          proposalId: null,
          documentFormat: checked.format, restoredFromRevisionId: null,
        })
        const mediaKeys = await attachMedia(tx, org, revisionId, checked)
        await tx.setCurrentRevision(org, data.postId, data.language, revisionId)
        await tx.insertTransition(org, { revisionId, from: null, to: "draft", actorId: ctx.actor.id })
        const staled = await staleDependents(tx, org, data.postId, data.language)
        await tx.insertEvent(org, { type: "revision.saved", postId: data.postId, data: { revisionId, language: data.language } })
        await staledEvents(tx, org, data.postId, data.language, staled)
        return { revisionId, mediaKeys }
      })
    }),

    submitForReview: (ctx, raw) => command("submitForReview", ctx, async meter => {
      const ref = parse(input.revisionRef, raw)
      human(ctx)
      const check: Check = { principal: actor(ctx), action: "revision.submit", language: ref.language, postId: ref.postId }
      return authorized(ctx, meter, [check], tx => transition(tx, ctx, ref, "draft", "review"))
    }),

    approve: (ctx, raw) => command("approve", ctx, async meter => {
      const ref = parse(input.revisionRef, raw)
      human(ctx)
      const check: Check = { principal: actor(ctx), action: "revision.approve", language: ref.language, postId: ref.postId }
      return authorized(ctx, meter, [check], tx => transition(tx, ctx, ref, "review", "approved"))
    }),

    publish: (ctx, raw) => command("publish", ctx, async meter => {
      const data = parse(input.publish, raw)
      human(ctx)
      const org = ctx.organizationId
      const check: Check = { principal: actor(ctx), action: "publication.publish", language: data.language, postId: data.postId }
      return authorized(ctx, meter, [check], async tx => {
        await lockPost(tx, org, data.postId, "update")
        await tx.insertEvent(org, await publishLocked(tx, org, data, ctx.actor.id))
        return { revisionId: data.revisionId }
      })
    }),

    unpublish: (ctx, raw) => command("unpublish", ctx, async meter => {
      const { postId, language, expectedPublishedRevisionId } = parse(input.unpublish, raw)
      human(ctx)
      const org = ctx.organizationId
      return authorized(ctx, meter, [{ principal: actor(ctx), action: "publication.unpublish", postId, language }], async tx => {
        await lockPost(tx, org, postId, "update")
        const current = await tx.getPublication(org, postId, language)
        if (!current || current.revisionId !== expectedPublishedRevisionId) return fail("conflict", "The publication changed since it was read")
        await tx.removePublication(org, current, ctx.actor.id)
        await tx.insertEvent(org, { type: "publication.unpublished", postId, data: { language, revisionId: current.revisionId, slug: current.slug } })
        return { revisionId: current.revisionId }
      })
    }),

    schedulePublication: (ctx, raw) => command("schedulePublication", ctx, async meter => {
      const data = parse(input.schedule, raw)
      human(ctx)
      const org = ctx.organizationId
      const { postId, language, revisionId } = data
      const publishAt = new Date(data.publishAt)
      // Input first, like every other field; checked again under the locks with the clock at that time.
      const inWindow = () => {
        const delay = publishAt.getTime() - now().getTime()
        if (!(delay > 0 && delay <= limits.scheduleDays * 86_400_000)) {
          fail("invalid_input", "Choose a future instant within the scheduling horizon", [{ path: "publishAt", message: "Outside the scheduling window" }])
        }
      }
      inWindow()
      return authorized(ctx, meter, [{ principal: actor(ctx), action: "publication.schedule", language, postId }], async tx => {
        await lockPost(tx, org, postId, "update")
        inWindow()
        await publishable(tx, org, data)
        const scheduleId = randomUUID()
        const inserted = await tx.insertSchedule({ ...data, organizationId: org, id: scheduleId, actorId: ctx.actor.id, publishAt, state: "scheduled" })
        if (!inserted) fail("conflict", "An active schedule already exists")
        await tx.insertEvent(org, { type: "schedule.created", postId, data: { scheduleId, language, revisionId } })
        return { scheduleId }
      })
    }),

    cancelSchedule: (ctx, raw) => command("cancelSchedule", ctx, async meter => {
      const { scheduleId } = parse(input.cancel, raw)
      human(ctx)
      const org = ctx.organizationId
      const known = await read(tx => tx.getSchedule(org, scheduleId, "read"))
      if (!known) return fail("not_found", "Schedule not found")
      const { postId, language } = known
      return authorized(ctx, meter, [{ principal: actor(ctx), action: "publication.schedule", language, postId }], async tx => {
        await lockPost(tx, org, postId, "update")
        const row = await tx.getSchedule(org, scheduleId, "update")
        if (row?.state !== "scheduled") fail("conflict", "Schedule is no longer active")
        await tx.finishSchedule(org, scheduleId, "cancelled", null)
        await tx.insertEvent(org, { type: "schedule.cancelled", postId, data: { scheduleId, language } })
        return { scheduleId }
      })
    }),

    runDuePublications: async raw => {
      const started = performance.now()
      const finishInvocation = (outcome: TelemetryEvent["outcome"]) => {
        emitTelemetry({
          command: "runDuePublications",
          outcome,
          durationMs: Math.round(performance.now() - started),
          policyAttempts: 0,
          packageVersion,
        })
      }
      try {
        let limit: number
        try {
          ({ limit } = parse(input.due, raw))
        } catch (error) {
          if (error instanceof Failure) {
            finishInvocation(error.error.code)
            return { ok: false, error: error.error }
          }
          throw error
        }
        let candidates: ScheduleRecord[]
        try {
          candidates = await read(tx => tx.listDue(now(), limit))
        } catch (error) {
          if (error instanceof Failure && error.error.code === "unavailable") {
            finishInvocation("unavailable")
            return { ok: false, error: error.error }
          }
          if (isTransient(error)) {
            finishInvocation("unavailable")
            return { ok: false, error: new Failure("unavailable", "Cannot list due schedules").error }
          }
          throw error
        }
        const report: DueReport = { executed: 0, failed: 0, skipped: 0, unavailable: 0 }
        for (const row of candidates) {
          const itemStarted = performance.now()
          let attempts = 0
          let outcome: DueOutcome = "unavailable"
          let dueResult: DueItemResult = "unavailable"
          let failureCode: "access_denied" | "conflict" | undefined
          let telemetryOutcome: TelemetryEvent["outcome"] = "unavailable"
          try {
            const run = await runSchedule(row, () => { attempts += 1 })
            outcome = run.outcome
            dueResult = run.outcome
            if (run.outcome === "failed") failureCode = run.failureCode
            telemetryOutcome = run.outcome === "failed"
              ? run.failureCode
              : run.outcome === "executed" || run.outcome === "skipped" ? "ok" : "unavailable"
          } catch (error) {
            // Unexpected defects stay contained per item and are counted in the legacy unavailable bucket.
            telemetryOutcome = isTransientError(error) ? "unavailable" : "internal_error"
            dueResult = isTransientError(error) ? "unavailable" : "internal_error"
          }
          report[outcome] += 1
          emitTelemetry({
            command: "runDuePublications.item",
            outcome: telemetryOutcome,
            durationMs: Math.round(performance.now() - itemStarted),
            policyAttempts: attempts,
            packageVersion,
            due: { result: dueResult, ...(failureCode ? { failureCode } : {}) },
          })
        }
        finishInvocation("ok")
        return { ok: true, value: report }
      } catch (error) {
        finishInvocation("internal_error")
        throw error
      }
    },

    requestTranslation: (ctx, raw) => command("requestTranslation", ctx, async meter => {
      const request = parse(input.translation, raw)
      human(ctx)
      return openOperation(ctx, meter, request, "initial", null)
    }),

    regenerateTranslation: (ctx, raw) => command("regenerateTranslation", ctx, async meter => {
      const data = parse(input.regeneration, raw)
      human(ctx)
      const previous = await findOperation(ctx, data.previousOperationId)
      const request: FrozenRequest = {
        postId: previous.postId,
        sourceLanguage: previous.sourceLanguage,
        sourceRevisionId: data.sourceRevisionId,
        targetLanguage: previous.targetLanguage,
        targetBaseRevisionId: data.targetBaseRevisionId,
        agent: previous.agent,
        options: previous.options,
        limits: previous.limits,
      }
      return openOperation(ctx, meter, request, `intent:${data.intentId}`, previous.id)
    }),

    getTranslationJob: (ctx, raw) => command("getTranslationJob", ctx, async meter => {
      const { operationId } = parse(input.operationRef, raw)
      const operation = await findOperation(ctx, operationId)
      const checks = executor(ctx, operation.delegatorId, [
        { action: "source.read", language: operation.sourceLanguage, postId: operation.postId },
        { action: "translation.complete", language: operation.targetLanguage, postId: operation.postId },
      ])
      return authorized(ctx, meter, checks, async tx => {
        const source = (await tx.getRevision(ctx.organizationId, operation.sourceRevisionId))!
        return {
          operationId,
          postId: operation.postId,
          source: { language: source.language, revisionId: source.id, ...contentOf(source) },
          targetLanguage: operation.targetLanguage,
          targetBaseRevisionId: operation.targetBaseRevisionId,
          agent: operation.agent,
          options: operation.options,
          limits: operation.limits,
        }
      })
    }),

    completeTranslation: (ctx, raw) => command("completeTranslation", ctx, async meter => {
      const data = parse(input.completion, raw)
      meter.usage = data.usage
      const org = ctx.organizationId
      const known = await findOperation(ctx, data.operationId)
      const checked = known.status === "completed" ? null : await validContent(data.result)
      const checks = executor(ctx, known.delegatorId, [
        { action: "source.read", language: known.sourceLanguage, postId: known.postId },
        { action: "translation.complete", language: known.targetLanguage, postId: known.postId },
      ])
      return authorized(ctx, meter, checks, async tx => {
        const operation = (await tx.getOperation(org, data.operationId, true))!
        if (operation.status === "completed") {
          const existing = (await tx.getProposal(org, operation.proposalId!, false))!
          return { proposalId: existing.id, state: existing.state, created: false, mediaKeys: existing.mediaKeys ?? await mediaKeysOf(existing.result) }
        }
        if (!checked) return fail("conflict", "Operation state changed; retry")
        const { usage } = data
        const issues: Issue[] = []
        if (usage.outputTokens > operation.limits.maxOutputTokens) issues.push({ path: "usage.outputTokens", message: "Exceeds the frozen limit" })
        if (usage.costMicros > operation.limits.maxCostMicros) issues.push({ path: "usage.costMicros", message: "Exceeds the frozen limit" })
        if (usage.durationMs > operation.limits.timeoutMs) issues.push({ path: "usage.durationMs", message: "Exceeds the frozen limit" })
        if (issues.length > 0) fail("invalid_input", "The result exceeds the limits frozen in the request", issues)
        const mediaKeys = await verifyMedia(tx, org, checked)
        await lockPost(tx, org, operation.postId, "share")
        // The organization budget is locked after the post and before taxonomy (spec 004, Q09).
        const atx = tx as AgentsStoreTransaction
        const budgetScope = await atx.lockBudgetScope(org, null)
        if (budgetScope) {
          const period = periodOf(now())
          let budgetPeriod = await atx.getBudgetPeriod(org, null, period, true)
          if (!budgetPeriod) budgetPeriod = await atx.insertBudgetPeriod(org, null, period, budgetScope.limitMicros)
          const settled = budgetInt(budgetPeriod.settledMicros, "settledMicros", false)!
          const reserved = budgetInt(budgetPeriod.reservedMicros, "reservedMicros", false)!
          const total = BigInt(settled) + BigInt(usage.costMicros)
          if (total > BigInt(MAX_PERIOD_MICROS) || total > MAX_SAFE_BIGINT) {
            fail("invalid_input", "The budget period total is outside the supported range", [{ path: "usage.costMicros", message: "Period total overflow" }])
          }
          await atx.updateBudgetPeriod(org, budgetPeriod.id, { settledMicros: Number(total) })
          await atx.insertBudgetLedger(org, { agentId: null, period, runId: null, kind: "debit", amountMicros: usage.costMicros })
          void reserved
        }
        await verifyTerms(tx, org, data.result.terms)
        const current = (await currentRevisionId(tx, org, operation.postId, operation.sourceLanguage)) === operation.sourceRevisionId
          && (await currentRevisionId(tx, org, operation.postId, operation.targetLanguage)) === operation.targetBaseRevisionId
        const proposal: ProposalRecord = {
          id: randomUUID(),
          operationId: operation.id,
          postId: operation.postId,
          sourceLanguage: operation.sourceLanguage,
          sourceRevisionId: operation.sourceRevisionId,
          targetLanguage: operation.targetLanguage,
          targetBaseRevisionId: operation.targetBaseRevisionId,
          agentVersion: operation.agent.version,
          executorId: ctx.actor.id,
          state: current ? "pending" : "stale",
          mediaKeys,
          result: contentOf(data.result),
          usage,
          decidedBy: null,
          acceptedRevisionId: null,
        }
        await tx.insertProposal(org, proposal)
        await checkpoint("proposal.inserted")
        await tx.completeOperation(org, operation.id, proposal.id)
        await tx.insertEvent(org, {
          type: "proposal.created",
          postId: operation.postId,
          data: {
            proposalId: proposal.id,
            operationId: operation.id,
            sourceRevisionId: operation.sourceRevisionId,
            targetBaseRevisionId: operation.targetBaseRevisionId,
            state: proposal.state,
          },
        })
        return { proposalId: proposal.id, state: proposal.state, created: true, mediaKeys }
      })
    }),

    acceptProposal: (ctx, raw) => command("acceptProposal", ctx, async meter => {
      const { proposalId } = parse(input.proposalRef, raw)
      human(ctx)
      const org = ctx.organizationId
      const known = await findProposal(ctx, proposalId)
      const checks: Check[] = [
        { principal: actor(ctx), action: "proposal.decide", language: known.targetLanguage, postId: known.postId },
        { principal: actor(ctx), action: "revision.edit", language: known.targetLanguage, postId: known.postId },
      ]
      if (known.kind === "translation") {
        checks.push({ principal: actor(ctx), action: "source.read", language: known.sourceLanguage!, postId: known.postId })
      }
      const checked = await validateStored(ctx, meter, checks, known.result)
      return authorized(ctx, meter, checks, async tx => {
        await lockPost(tx, org, known.postId, "update")
        const proposal = (await getProposalRecord(tx, org, proposalId, true)) ?? fail("not_found", "Proposal not found")
        if (proposal.state === "stale") fail("stale", "The proposal is stale")
        if (proposal.state !== "pending") fail("conflict", `The proposal was already ${proposal.state}`)
        const basesCurrent = proposal.kind === "translation"
          ? (await currentRevisionId(tx, org, proposal.postId, proposal.sourceLanguage!)) === proposal.sourceRevisionId
            && (await currentRevisionId(tx, org, proposal.postId, proposal.targetLanguage)) === proposal.targetBaseRevisionId
          : (await currentRevisionId(tx, org, proposal.postId, proposal.targetLanguage)) === proposal.targetBaseRevisionId
        if (!basesCurrent) fail("stale", "The proposal is stale")
        await verifyTerms(tx, org, proposal.result.terms)
        const revisionId = randomUUID()
        await tx.insertRevision(org, {
          id: revisionId, postId: proposal.postId, language: proposal.targetLanguage, state: "draft",
          parentRevisionId: proposal.targetBaseRevisionId, authorId: ctx.actor.id, ...contentOf(proposal.result),
          translatedFromLanguage: proposal.kind === "translation" ? proposal.sourceLanguage : null,
          translatedFromRevisionId: proposal.kind === "translation" ? proposal.sourceRevisionId : null,
          proposalId: proposal.id, documentFormat: checked.format, restoredFromRevisionId: null,
        })
        const mediaKeys = await attachMedia(tx, org, revisionId, checked)
        await tx.setCurrentRevision(org, proposal.postId, proposal.targetLanguage, revisionId)
        await tx.insertTransition(org, { revisionId, from: null, to: "draft", actorId: ctx.actor.id })
        if (agentsStore) await (tx as AgentsStoreTransaction).decideAgentProposal(org, proposalId, "accepted", ctx.actor.id, revisionId)
        else await tx.decideProposal(org, proposalId, "accepted", ctx.actor.id, revisionId)
        const staled = await staleDependents(tx, org, proposal.postId, proposal.targetLanguage)
        await tx.insertEvent(org, {
          type: "proposal.accepted", postId: proposal.postId,
          data: { proposalId, revisionId, kind: proposal.kind, runId: proposal.runId },
        })
        await tx.insertEvent(org, {
          type: "revision.saved", postId: proposal.postId, data: { revisionId, language: proposal.targetLanguage },
        })
        await staledEvents(tx, org, proposal.postId, proposal.targetLanguage, staled)
        return { revisionId, mediaKeys }
      })
    }),

    rejectProposal: (ctx, raw) => command("rejectProposal", ctx, async meter => {
      const { proposalId } = parse(input.proposalRef, raw)
      human(ctx)
      const org = ctx.organizationId
      const known = await findProposal(ctx, proposalId)
      const check: Check = { principal: actor(ctx), action: "proposal.decide", language: known.targetLanguage, postId: known.postId }
      return authorized(ctx, meter, [check], async tx => {
        await lockPost(tx, org, known.postId, "update")
        const proposal = (await getProposalRecord(tx, org, proposalId, true)) ?? fail("not_found", "Proposal not found")
        if (proposal.state === "stale") fail("stale", "The proposal is already stale")
        if (proposal.state !== "pending") fail("conflict", `The proposal was already ${proposal.state}`)
        if (agentsStore) await (tx as AgentsStoreTransaction).decideAgentProposal(org, proposalId, "rejected", ctx.actor.id, null)
        else await tx.decideProposal(org, proposalId, "rejected", ctx.actor.id, null)
        await tx.insertEvent(org, {
          type: "proposal.rejected", postId: proposal.postId,
          data: { proposalId, kind: proposal.kind, runId: proposal.runId },
        })
        return { proposalId }
      })
    }),

    getProposal: (ctx, raw) => command("getProposal", ctx, async meter => {
      const { proposalId } = parse(input.proposalRef, raw)
      undelegated(ctx)
      const known = await findProposal(ctx, proposalId)
      const check: Check = { principal: actor(ctx), action: "proposal.read", language: known.targetLanguage, postId: known.postId }
      return authorized(ctx, meter, [check], async tx => {
        const record = (await getProposalRecord(tx, ctx.organizationId, proposalId, false)) ?? fail("not_found", "Proposal not found")
        return proposalView(record)
      })
    }),

    getVariant: (ctx, raw) => command("getVariant", ctx, async meter => {
      const data = parse(input.variantRef, raw)
      undelegated(ctx)
      const org = ctx.organizationId
      const check: Check = { principal: actor(ctx), action: "revision.read", language: data.language, postId: data.postId }
      return authorized(ctx, meter, [check], async tx => {
        const variant = (await tx.getVariant(org, data.postId, data.language)) ?? fail("not_found", "Variant not found")
        const revision = (await tx.getRevision(org, variant.currentRevisionId))!
        const translation = await translationOf(tx, org, revision)
        return {
          postId: data.postId,
          language: data.language,
          revisionId: revision.id,
          state: revision.state,
          content: contentOf(revision),
          publishedRevisionId: variant.publishedRevisionId,
          translation,
        }
      })
    }),

    listVariants: (ctx, raw) => command("listVariants", ctx, async meter => {
      const { postId } = parse(input.postRef, raw)
      undelegated(ctx)
      const org = ctx.organizationId
      meter.policyAttempts = 1
      const variants = await read(async tx => {
        if (!(await tx.lockPost(org, postId, "share"))) fail("not_found", "Post not found")
        return Promise.all((await tx.listVariants(org, postId)).map(async variant => {
          const revision = (await tx.getRevision(org, variant.currentRevisionId))!
          return {
            language: variant.language,
            revisionId: revision.id,
            state: revision.state,
            publishedRevisionId: variant.publishedRevisionId,
            translation: await translationOf(tx, org, revision),
          }
        }))
      })
      const allowed = await decide(ctx, variants.map(variant => ({
        principal: actor(ctx), action: "revision.read" as const, language: variant.language, postId,
      })))
      return variants.filter((_, index) => allowed[index])
    }),

    compareRevisions: (ctx, raw) => command("compareRevisions", ctx, async meter => {
      const data = parse(input.compare, raw)
      undelegated(ctx)
      const org = ctx.organizationId
      const check: Check = { principal: actor(ctx), action: "revision.read", language: data.language, postId: data.postId }
      const pair = await authorized(ctx, meter, [check], async tx => {
        const load = async (revisionId: string) => {
          const revision = await tx.getRevision(org, revisionId)
          return revision && revision.postId === data.postId && revision.language === data.language
            ? revision
            : fail("not_found", "Revision not found in this post and language")
        }
        const from = await load(data.fromRevisionId)
        const to = await load(data.toRevisionId)
        for (const [path, revision] of [["fromRevisionId", from], ["toRevisionId", to]] as const) {
          if (topLevel(revision.document).length > limits.documentNodes) {
            fail("invalid_input", `Comparison is limited to ${limits.documentNodes} top-level blocks per revision`,
              [{ path, message: "Too many top-level blocks to compare" }])
          }
        }
        return { from, to }
      })
      return compareRevisions(pair.from, pair.to)
    }),

    restoreRevision: (ctx, raw) => command("restoreRevision", ctx, meter => copyDraft(ctx, meter, parse(input.restore, raw))),

    acknowledgeSource: (ctx, raw) => command("acknowledgeSource", ctx, meter => {
      const { sourceRevisionId, ...data } = parse(input.acknowledge, raw)
      return copyDraft(ctx, meter, { ...data, revisionId: data.expectedRevisionId }, sourceRevisionId)
    }),

    getPublished: (ctx, raw) => command("getPublished", ctx, async meter => {
      const lookup = parse(input.published, raw)
      undelegated(ctx)
      const org = ctx.organizationId
      const notFound = () => fail("not_found", "Nothing is published for this lookup")
      const view = async (tx: StoreTransaction, publication: PublicationRecord): Promise<PublishedView> => {
        const revision = (await tx.getRevision(org, publication.revisionId))!
        const others = (await tx.listPostPublications(org, publication.postId)).filter(other => other.language !== publication.language)
        return {
          postId: publication.postId,
          language: publication.language,
          revisionId: revision.id,
          publishedAt: publication.publishedAt,
          firstPublishedAt: publication.firstPublishedAt,
          ...contentOf(revision),
          mediaKeys: await tx.getRevisionMedia(org, revision.id),
          alternates: others.map(other => ({ language: other.language, slug: other.slug })),
          taxonomy: await taxonomyOf(tx, org, revision.terms, publication.language),
        }
      }
      /** Keeps only alternates whose publication the actor may read; the policy is asked per language. */
      const readableAlternates = async (published: PublishedView): Promise<PublishedView> => {
        const allowed = await decide(ctx, published.alternates.map(alternate => check(published.postId, alternate.language)))
        return { ...published, alternates: published.alternates.filter((_, index) => allowed[index]) }
      }
      const check = (postId: string, language = lookup.language): Check => ({ principal: actor(ctx), action: "publication.read", language, postId })
      if ("postId" in lookup) {
        return readableAlternates(await authorized(ctx, meter, [check(lookup.postId)], async tx =>
          view(tx, (await tx.getPublication(org, lookup.postId, lookup.language)) ?? notFound())))
      }
      // Resolve the slug, ask the policy about that post, then confirm the slug still points to it.
      for (let attempt = 1; attempt <= POLICY_ATTEMPTS; attempt++) {
        const found = (await read(tx => tx.findPublicationBySlug(org, lookup.language, lookup.slug))) ?? notFound()
        let outcome: PublishedView | typeof MOVED
        try {
          outcome = await authorized(ctx, meter, [check(found.postId)], async tx => {
            const publication = await tx.findPublicationBySlug(org, lookup.language, lookup.slug)
            return publication?.postId === found.postId ? view(tx, publication) : MOVED
          })
        } catch (error) {
          // A slug is guessable: an unreadable post behaves like an unknown slug.
          if (error instanceof Failure && error.error.code === "access_denied") return notFound()
          throw error
        }
        if (outcome !== MOVED) return readableAlternates(outcome)
      }
      return fail("unavailable", "The slug changed during the request; retry")
    }),

    listPublished: (ctx, raw) => command("listPublished", ctx, async meter => {
      const data = parse(input.listPublished, raw)
      const org = ctx.organizationId
      // The cursor is input: it is checked before the delegation, like every other field.
      const filter = `${data.category ?? ""}|${data.tag ?? ""}`
      const after = data.cursor ? decodeListingCursor(org, data.language, filter, data.cursor) : null
      undelegated(ctx)
      const rows = await authorized(ctx, meter, [{ principal: actor(ctx), action: "publication.read", language: data.language }], async tx => {
        const page = await tx.listPublications(org, data.language, after, data.limit, data)
        return Promise.all(page.map(async publication => ({ publication, revision: (await tx.getRevision(org, publication.revisionId))! })))
      })
      // Post-level policy, as for getPublished: refused posts are left out of the page.
      const allowed = await decide(ctx, rows.map(({ publication }) => ({
        principal: actor(ctx), action: "publication.read" as const, language: data.language, postId: publication.postId,
      })))
      const items: PublishedSummary[] = rows.filter((_, index) => allowed[index]).map(({ publication, revision }) => ({
        postId: publication.postId,
        language: publication.language,
        revisionId: revision.id,
        slug: publication.slug,
        title: revision.title,
        excerpt: revision.excerpt,
        seo: seoOf(revision.seo),
        publishedAt: publication.publishedAt,
        firstPublishedAt: publication.firstPublishedAt,
      }))
      const last = rows.at(-1)?.publication
      const cursor = rows.length === data.limit && last
        ? encodeCursor({ v: 1, k: "published", o: tenant(org), l: data.language, f: filter, t: last.listingKey, p: last.postId })
        : null
      return { items, cursor }
    }),

    createTerm: (ctx, raw) => command("createTerm", ctx, async meter => {
      const data = parse(input.createTerm, raw)
      human(ctx)
      const org = ctx.organizationId
      const parentId = data.parentId ?? null
      const checks: Check[] = [{ principal: actor(ctx), action: "taxonomy.manage", language: data.language }]
      // Placing a term in the tree is organization-wide, like moving it.
      if (parentId) checks.push({ principal: actor(ctx), action: "taxonomy.manage", language: ANY_LANGUAGE })
      return authorized(ctx, meter, checks, async tx => {
        await tx.lockTaxonomy(org)
        if (parentId) await placeable(tx, org, data.kind, null, parentId)
        const termId = randomUUID()
        await tx.insertTerm(org, { id: termId, kind: data.kind, parentId, archived: false, createdBy: ctx.actor.id })
        const localized = await tx.setTermLocalization(org, {
          termId, kind: data.kind, language: data.language, name: data.name, slug: data.slug, description: data.description,
        })
        if (!localized) fail("conflict", "The slug is already used by another term of this kind and language")
        await tx.insertEvent(org, { type: "term.localized", postId: null, data: { termId, kind: data.kind, language: data.language, slug: data.slug, previousSlug: null, parentId } })
        return { termId }
      })
    }),

    localizeTerm: (ctx, raw) => command("localizeTerm", ctx, async meter => {
      const data = parse(input.localizeTerm, raw)
      human(ctx)
      const org = ctx.organizationId
      const check: Check = { principal: actor(ctx), action: "taxonomy.manage", language: data.language }
      return authorized(ctx, meter, [check], async tx => {
        await tx.lockTaxonomy(org)
        const [term] = await tx.getTerms(org, [data.termId])
        if (!term) return fail("not_found", "Term not found")
        const localized = await tx.setTermLocalization(org, {
          termId: term.id, kind: term.kind, language: data.language, name: data.name, slug: data.slug, description: data.description,
        })
        if (!localized) return fail("conflict", "The slug is already used by another term of this kind and language")
        await tx.insertEvent(org, {
          type: "term.localized", postId: null,
          data: { termId: term.id, kind: term.kind, language: data.language, slug: data.slug, previousSlug: localized.previousSlug },
        })
        return { termId: term.id, previousSlug: localized.previousSlug }
      })
    }),

    moveTerm: (ctx, raw) => command("moveTerm", ctx, async meter => {
      const data = parse(input.moveTerm, raw)
      human(ctx)
      const org = ctx.organizationId
      const check: Check = { principal: actor(ctx), action: "taxonomy.manage", language: ANY_LANGUAGE }
      return authorized(ctx, meter, [check], async tx => {
        await tx.lockTaxonomy(org)
        const [term] = await tx.getTerms(org, [data.termId])
        if (!term) return fail("not_found", "Term not found")
        if (term.kind !== "category") return fail("invalid_input", "Only categories can move")
        if (data.parentId) await placeable(tx, org, term.kind, term.id, data.parentId)
        await tx.setTermParent(org, term.id, data.parentId)
        await tx.insertEvent(org, { type: "term.moved", postId: null, data: { termId: term.id, parentId: data.parentId } })
        return { termId: term.id }
      })
    }),

    archiveTerm: (ctx, raw) => command("archiveTerm", ctx, async meter => {
      const { termId } = parse(input.termRef, raw)
      human(ctx)
      const org = ctx.organizationId
      const check: Check = { principal: actor(ctx), action: "taxonomy.manage", language: ANY_LANGUAGE }
      return authorized(ctx, meter, [check], async tx => {
        await tx.lockTaxonomy(org)
        if ((await tx.getTerms(org, [termId])).length === 0) return fail("not_found", "Term not found")
        const archived = await tx.archiveTerm(org, termId)
        if (archived) await tx.insertEvent(org, { type: "term.archived", postId: null, data: { termId } })
        return { termId, archived: true }
      })
    }),

    listTerms: (ctx, raw) => command("listTerms", ctx, async meter => {
      const data = parse(input.listTerms, raw)
      undelegated(ctx)
      const org = ctx.organizationId
      const publicScope = data.scope === "public"
      const check: Check = { principal: actor(ctx), action: publicScope ? "publication.read" : "taxonomy.read", language: data.language }
      const rows = await authorized(ctx, meter, [check], tx => tx.listTermLocalizations(org, data.language, data.kind ?? null, publicScope))
      const ids = [...new Set(rows.flatMap(row => row.postIds))]
      const decisions = await decide(ctx, ids.map(postId => ({ ...check, postId })))
      const allowed = new Set(ids.filter((_, i) => decisions[i]))
      const visible = publicScope ? rows.filter(row => row.postIds.some(id => allowed.has(id))) : rows
      return visible.map(term => publicScope
        ? { termId: term.termId, kind: term.kind, name: term.name, slug: term.slug, parentId: term.parentId }
        : { termId: term.termId, kind: term.kind, name: term.name, slug: term.slug, parentId: term.parentId, description: term.description, archived: term.archived })
    }),

    registerMedia: (ctx, raw) => command("registerMedia", ctx, async meter => {
      const { key } = parse(input.media, raw)
      human(ctx)
      const port = options.media ?? fail("invalid_input", "No media storage port is configured")
      const org = ctx.organizationId
      const checks: Check[] = [{ principal: actor(ctx), action: "media.register", language: ANY_LANGUAGE }]
      // Authorize before asking the host storage, so a refused actor cannot probe keys.
      await authorized(ctx, meter, checks, async () => null)
      let info: MediaInfo | null
      try {
        info = await port.stat({ organizationId: org, key })
      } catch {
        return fail("unavailable", "The media storage could not answer; retry")
      }
      if (!info) return fail("invalid_input", "The key does not exist in the media storage", [{ path: "key", message: "Unknown key" }])
      const valid = input.mediaInfo.safeParse(info)
      if (!valid.success) fail("invalid_input", "The media storage returned invalid metadata", zodIssues(valid.error))
      const stat = valid.data!
      return authorized(ctx, meter, checks, async tx => {
        const info: MediaInfo = {
          mimeType: stat.mimeType.toLowerCase(), bytes: stat.bytes,
          ...(stat.width === undefined ? {} : { width: stat.width }),
          ...(stat.height === undefined ? {} : { height: stat.height }),
        }
        const created = await tx.insertMedia(org, { key, ...info, createdBy: ctx.actor.id })
        const record = created ? info : (await tx.getMedia(org, [key]))[0]!
        if (created) await tx.insertEvent(org, { type: "media.registered", postId: null, data: { key } })
        return {
          key, mimeType: record.mimeType, bytes: record.bytes,
          ...(record.width === undefined ? {} : { width: record.width }),
          ...(record.height === undefined ? {} : { height: record.height }),
          created,
        }
      })
    }),

    getMediaUsage: (ctx, raw) => command("getMediaUsage", ctx, async meter => {
      const { key } = parse(input.media, raw)
      undelegated(ctx)
      const org = ctx.organizationId
      const usage = await authorized(ctx, meter, [{ principal: actor(ctx), action: "media.read", language: ANY_LANGUAGE }], async tx => {
        if ((await tx.getMedia(org, [key])).length === 0) fail("not_found", "Media key not found")
        return tx.getMediaUsage(org, key)
      })
      const allowed = await decide(ctx, [
        ...usage.revisions.map(item => ({ principal: actor(ctx), action: "revision.read" as const, language: item.language, postId: item.postId })),
        ...usage.publications.map(item => ({ principal: actor(ctx), action: "publication.read" as const, language: item.language, postId: item.postId })),
      ])
      return {
        key,
        revisions: usage.revisions.filter((_, index) => allowed[index]),
        publications: usage.publications.filter((_, index) => allowed[usage.revisions.length + index]),
      }
    }),

    listEvents: async raw => {
      const parsed = input.listEvents.safeParse(raw)
      if (!parsed.success) return { ok: false, error: new Failure("invalid_input", "Invalid input", zodIssues(parsed.error)).error }
      const data = parsed.data
      try {
        const after = data.after ? decodeEventCursor(data.organizationId, data.after) : { position: 0, id: null }
        const rows = await store.transaction(async tx => {
          // The event the cursor points to must still be the one delivered. A different or missing event means this
          // database is not the one the cursor was read from (an older backup was restored): never skip silently.
          if (after.position > 0 && (await tx.getEventId(data.organizationId, after.position)) !== after.id) {
            fail("invalid_input", "The cursor does not match this organization's events; was an older backup restored?",
              [{ path: "after", message: "Reset the consumer to null and rebuild from listPublished" }])
          }
          return tx.listEvents(data.organizationId, after.position, data.limit)
        })
        const last = rows.at(-1)
        const proposalEvents = new Set(["proposal.created", "proposal.staled", "proposal.accepted", "proposal.rejected"])
        return {
          ok: true,
          value: {
            events: rows.map(row => {
              const data = proposalEvents.has(row.type)
                ? { ...row.data, ...(typeof row.data.kind === "string" ? {} : { kind: "translation" }), ...(row.data.runId === undefined ? { runId: null } : {}) }
                : row.data
              return { type: row.type, postId: row.postId, data, createdAt: row.createdAt }
            }),
            cursor: encodeCursor({
              v: 2, k: "events", o: tenant(data.organizationId),
              p: last?.position ?? after.position, e: last?.id ?? after.id,
            }),
          },
        }
      } catch (error) {
        if (error instanceof Failure) return { ok: false, error: error.error }
        if (isTransient(error)) return { ok: false, error: new Failure("unavailable", "Persistence is temporarily unavailable; retry").error }
        throw error
      }
    },

    runDuePublicationsDetailed: async raw => {
      const started = performance.now()
      const finishInvocation = (outcome: TelemetryEvent["outcome"]) => {
        emitTelemetry({
          command: "runDuePublicationsDetailed",
          outcome,
          durationMs: Math.round(performance.now() - started),
          policyAttempts: 0,
          packageVersion,
        })
      }
      try {
        let data: z.output<typeof input.dueDetailed>
        try {
          data = parse(input.dueDetailed, raw)
        } catch (error) {
          if (error instanceof Failure) {
            finishInvocation(error.error.code)
            return { ok: false, error: error.error }
          }
          throw error
        }
        let cutoff: DueUtcInstant
        let after: DueCursorPosition | null
        try {
          if (data.rotation.cursor === null) {
            cutoff = dueInstantOf(now())
            after = null
          } else {
            const decoded = decodeDueCursor(data.rotation.cursor)
            cutoff = decoded.cutoff
            after = decoded.after
          }
        } catch (error) {
          if (error instanceof Failure) {
            finishInvocation(error.error.code)
            return { ok: false, error: error.error }
          }
          throw error
        }
        let page: DuePage
        try {
          page = await read(async tx => {
            if (!tx.listDuePage) return fail("invalid_input", "This store does not support due publications rotation")
            return tx.listDuePage!(cutoff, after, data.limit)
          })
        } catch (error) {
          if (error instanceof Failure && error.error.code === "unavailable") {
            finishInvocation("unavailable")
            return { ok: false, error: error.error }
          }
          if (error instanceof Failure && error.error.code === "invalid_input") {
            finishInvocation("invalid_input")
            return { ok: false, error: error.error }
          }
          if (isTransient(error)) {
            finishInvocation("unavailable")
            return { ok: false, error: new Failure("unavailable", "Cannot list due schedules").error }
          }
          throw error
        }
        // Validate the adapter page/key contract before any item effect or cursor emission.
        let previous: DueCursorPosition | null = after
        const contractError = (message: string) => new Error(`Due page contract violation: ${message}`)
        if (!page || !Array.isArray(page.rows) || typeof page.hasMore !== "boolean") throw contractError("invalid page shape")
        if (page.rows.length > data.limit) throw contractError("page exceeds limit")
        if (page.hasMore && page.rows.length !== data.limit) throw contractError("hasMore requires exactly limit rows")
        for (const row of page.rows) {
          if (!row || typeof row !== "object" || !isRealUtcInstant(row.dueKey) || row.dueKey > cutoff) throw contractError("invalid dueKey")
          if (typeof row.organizationId !== "string" || row.organizationId.length < 1 || row.organizationId.length > 200) throw contractError("invalid organizationId")
          if (typeof row.id !== "string" || !id.safeParse(row.id).success) throw contractError("invalid id")
          if (previous && (row.dueKey < previous.publishAt
            || (row.dueKey === previous.publishAt && (row.id < previous.id
              || (row.id === previous.id && row.organizationId <= previous.organizationId))))) throw contractError("rows out of order")
          previous = { publishAt: row.dueKey, id: row.id, organizationId: row.organizationId }
        }
        const report: DueDetailedReport = {
          executed: 0, failed: 0, skipped: 0, unavailable: 0, internal_error: 0,
          examined: 0, items: [], rotation: { cursor: null, cycleComplete: true },
        }
        for (const row of page.rows) {
          const itemStarted = performance.now()
          let attempts = 0
          let result: DueItemResult = "unavailable"
          let failureCode: "access_denied" | "conflict" | undefined
          try {
            const run = await runSchedule(row, () => { attempts += 1 })
            result = run.outcome
            if (run.outcome === "failed") failureCode = run.failureCode
          } catch (error) {
            result = isTransientError(error) ? "unavailable" : "internal_error"
          }
          const reportItem: DueItemReport = {
            result,
            durationMs: Math.round(performance.now() - itemStarted),
            policyAttempts: attempts,
            ...(failureCode ? { failureCode } : {}),
          }
          if (result === "internal_error") report.internal_error += 1
          else report[result] += 1
          report.items.push(reportItem)
          emitTelemetry({
            command: "runDuePublications.item",
            outcome: result === "executed" || result === "skipped" ? "ok" : result === "internal_error" ? "internal_error" : result === "failed" ? failureCode! : "unavailable",
            durationMs: reportItem.durationMs,
            policyAttempts: attempts,
            packageVersion,
            due: { result, ...(failureCode ? { failureCode } : {}) },
          })
        }
        report.examined = report.items.length
        if (page.hasMore) {
          const last = previous!
          report.rotation = {
            cursor: encodeDueCursor({ v: 1, k: "due", cutoff, publishAt: last.publishAt, id: last.id, organizationId: last.organizationId }),
            cycleComplete: false,
          }
        } else {
          report.rotation = { cursor: null, cycleComplete: true }
        }
        finishInvocation("ok")
        return { ok: true, value: report }
      } catch (error) {
        // Contract violations and unexpected listing failures are recorded as internal_error and rethrown.
        if (error instanceof Failure) {
          if (error.error.code === "invalid_input" || error.error.code === "unavailable") {
            finishInvocation(error.error.code)
            return { ok: false, error: error.error }
          }
        }
        if (isTransient(error)) {
          finishInvocation("unavailable")
          return { ok: false, error: new Failure("unavailable", "Cannot list due schedules").error }
        }
        finishInvocation("internal_error")
        throw error
      }
    },

    createSkill: (ctx, raw) => command("createSkill", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const data = parse(input.skill, raw)
      human(ctx)
      const org = ctx.organizationId
      return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.manage", language: ANY_LANGUAGE }], async tx => {
        const atx = tx as AgentsStoreTransaction
        if (await atx.findSkillByKey(org, data.key)) fail("conflict", "A skill with this key already exists")
        const skillId = randomUUID()
        await atx.insertSkill(org, { id: skillId, key: data.key, name: data.name, description: "", createdBy: ctx.actor.id, createdAt: now() })
        await tx.insertEvent(org, { type: "skill.created", postId: null, data: { skillId } })
        return { skillId }
      })
    }),
    createSkillVersion: (ctx, raw) => command("createSkillVersion", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const data = parse(input.skillVersion, raw)
      human(ctx)
      const org = ctx.organizationId
      return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.manage", language: ANY_LANGUAGE }], async tx => {
        const atx = tx as AgentsStoreTransaction
        const skill = await atx.lockSkill(org, data.skillId)
        if (!skill) fail("not_found", "Skill not found")
        const latest = await atx.getLatestSkillVersionNumber(org, data.skillId)
        if (latest !== data.expectedLatestNumber) fail("conflict", "The skill changed since the expected version was read")
        const number = latest + 1
        const skillVersionId = randomUUID()
        await atx.insertSkillVersion(org, {
          id: skillVersionId, skillId: data.skillId, number, instructions: data.instructions,
          requiredTools: data.requiredTools, createdBy: ctx.actor.id, createdAt: now(),
        })
        await tx.insertEvent(org, { type: "skill.version_created", postId: null, data: { skillId: data.skillId, skillVersionId, number } })
        return { skillVersionId, number }
      })
    }),
    createAgent: (ctx, raw) => command("createAgent", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const data = parse(input.agent, raw)
      human(ctx)
      const org = ctx.organizationId
      return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.manage", language: ANY_LANGUAGE }], async tx => {
        const atx = tx as AgentsStoreTransaction
        if (await atx.findAgentByKey(org, data.key)) fail("conflict", "An agent with this key already exists")
        const agentId = randomUUID()
        await atx.insertAgent(org, {
          id: agentId, key: data.key, name: data.name, description: data.description ?? "",
          state: "active", currentVersionId: null, createdBy: ctx.actor.id, createdAt: now(),
        })
        await tx.insertEvent(org, { type: "agent.created", postId: null, data: { agentId } })
        return { agentId }
      })
    }),
    createAgentVersion: (ctx, raw) => command("createAgentVersion", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const data = parse(input.agentVersion, raw)
      human(ctx)
      const org = ctx.organizationId
      const checks: Check[] = [{ principal: actor(ctx), action: "agent.manage", language: ANY_LANGUAGE }]
      const effectiveLimits = { ...AGENT_DEFAULTS, ...(options.limits ?? {}) } as typeof AGENT_DEFAULTS
      const allowedAutonomy = (options.agents?.allowedAutonomy ?? ["supervised", "propose"]) as readonly ("supervised" | "propose")[]
      if (!allowedAutonomy.includes(data.autonomy)) fail("invalid_input", "Autonomy is not allowed by the instance", [{ path: "autonomy", message: "Not in allowedAutonomy" }])
      if (new Set(data.outputs).size !== data.outputs.length) fail("invalid_input", "Duplicate proposal outputs")
      const inheritKeys = ["maxSteps", "maxOutputTokens", "maxCostMicros", "maxToolCalls", "maxAttempts", "timeoutMs", "maxRunAgeMs", "approvalMs", "allowedSeconds", "leaseMs"] as const
      const instanceOnly = ["retentionDays", "pageSize", "maxTokensPerStep", "maxPriceMicrosPerMillion"]
      const storedLimits: Record<string, number> = {}
      for (const key of inheritKeys) storedLimits[key] = effectiveLimits[key]
      for (const [key, value] of Object.entries(data.limits ?? {})) {
        if (instanceOnly.includes(key) || !(inheritKeys as readonly string[]).includes(key)) fail("invalid_input", `Limits.${key} is not accepted on a version`)
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > (effectiveLimits as Record<string, number>)[key]!) {
          return fail("invalid_input", `Invalid limits.${key}`, [{ path: `limits.${key}`, message: "Exceeds the instance limit" }])
        }
        storedLimits[key] = value
      }
      return authorized(ctx, meter, checks, async tx => {
        const atx = tx as AgentsStoreTransaction
        const agent = (await atx.lockAgent(org, data.agentId, "update")) ?? fail("not_found", "Agent not found")
        const latest = await atx.getLatestAgentVersionNumber(org, data.agentId)
        if (latest !== data.expectedLatestNumber) fail("conflict", "The agent changed since the expected version was read")
        const skillRequired = new Set<string>()
        const seenSkills = new Set<string>()
        for (const skillVersionId of data.skillVersionIds) {
          if (seenSkills.has(skillVersionId)) fail("invalid_input", "Duplicate skill version")
          seenSkills.add(skillVersionId)
          const skillVersion = await atx.getSkillVersion(org, skillVersionId)
          if (!skillVersion) return fail("invalid_input", "Skill version not found", [{ path: "skillVersionIds", message: "Unknown skill version" }])
          for (const tool of skillVersion.requiredTools) skillRequired.add(tool)
        }
        const toolSet = new Set(data.tools)
        if (new Set(data.tools).size !== data.tools.length) fail("invalid_input", "Duplicate tool")
        for (const required of skillRequired) {
          if (!toolSet.has(required)) fail("invalid_input", "A skill requires a tool missing from the version", [{ path: "tools", message: `Missing ${required}` }])
        }
        const models = options.agents?.models
        const toolsPort = options.agents?.tools
        let model: { capability: string } & { provider: string; modelId: string; maxOutputTokens: number; pricing: { inputMicrosPerMillion: number; outputMicrosPerMillion: number } }
        try {
          const described = models ? await models.describe({ organizationId: org, capability: data.model.capability }) : null
          if (!described) return fail("invalid_input", "Unknown model capability", [{ path: "model.capability", message: "Not registered" }])
          const { maxOutputTokens, pricing } = described
          if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 256 || maxOutputTokens > effectiveLimits.maxTokensPerStep) return fail("invalid_input", "Model maxOutputTokens is outside the instance ceiling")
          if (!Number.isSafeInteger(pricing?.inputMicrosPerMillion) || !Number.isSafeInteger(pricing?.outputMicrosPerMillion)
            || pricing.inputMicrosPerMillion < 0 || pricing.outputMicrosPerMillion < 0
            || pricing.inputMicrosPerMillion > effectiveLimits.maxPriceMicrosPerMillion || pricing.outputMicrosPerMillion > effectiveLimits.maxPriceMicrosPerMillion) {
            return fail("invalid_input", "Model pricing is outside the instance ceiling")
          }
          model = { capability: data.model.capability, provider: described.provider, modelId: described.modelId, maxOutputTokens, pricing }
        } catch (error) {
          if (error instanceof Failure) throw error
          return fail("unavailable", "The model registry could not answer; retry")
        }
        const fixed = new Set(["read_task_variant", "propose_revision", "propose_translation"])
        const frozenTools: Record<string, unknown>[] = []
        for (const toolId of data.tools) {
          if (fixed.has(toolId)) {
            frozenTools.push({ toolId, source: "scriptum", effect: toolId === "read_task_variant" ? "read" : "propose", authoring: false })
            continue
          }
          let described
          try {
            described = toolsPort ? await toolsPort.describe({ organizationId: org, toolId }) : null
          } catch {
            return fail("unavailable", "The tool registry could not answer; retry")
          }
          if (!described) return fail("invalid_input", "Unknown tool", [{ path: "tools", message: `Unknown ${toolId}` }])
          if (described.authoring === true || isAuthoringToolName(toolId)) fail("invalid_input", "Authoring tools cannot be registered for a run")
          if (described.source === "mcp" && described.effect === "read") fail("invalid_input", "MCP tools must be external")
          if (described.effect !== "read" && described.effect !== "external") fail("invalid_input", "Invalid tool effect")
          const checkedSchema = validateToolInputSchema(described.inputSchema)
          if (!checkedSchema.ok) {
            return fail("invalid_input", "Tool input schema is outside the supported JSON Schema subset", [{ path: "tools", message: checkedSchema.message }])
          }
          const descriptor: Record<string, unknown> = {
            toolId, source: described.source, effect: described.effect, inputSchema: checkedSchema.value,
            authoring: false, hash: digest({ toolId, source: described.source, effect: described.effect, inputSchema: checkedSchema.value, description: described.description ?? null }),
          }
          if (described.server !== undefined) descriptor.server = described.server
          if (described.description !== undefined) descriptor.description = described.description
          frozenTools.push(descriptor)
        }
        const number = latest + 1
        const agentVersionId = randomUUID()
        const version: AgentVersionRecord = {
          id: agentVersionId, agentId: data.agentId, number, instructions: data.instructions,
          model: model as unknown as Record<string, never>, tools: frozenTools as Record<string, never>[],
          autonomy: data.autonomy, outputs: data.outputs, limits: storedLimits,
          skillVersionIds: data.skillVersionIds, createdBy: ctx.actor.id, createdAt: now(),
        }
        await atx.insertAgentVersion(org, version)
        await tx.insertEvent(org, { type: "agent.version_created", postId: null, data: { agentId: data.agentId, agentVersionId, number } })
        return { agentVersionId, number }
      })
    }),
    activateAgentVersion: (ctx, raw) => command("activateAgentVersion", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const data = parse(input.activateAgentVersion, raw)
      human(ctx)
      const org = ctx.organizationId
      return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.manage", language: ANY_LANGUAGE }], async tx => {
        const atx = tx as AgentsStoreTransaction
        const agent = (await atx.lockAgent(org, data.agentId, "update")) ?? fail("not_found", "Agent not found")
        if (agent.state === "archived") conflict("agent_archived", "Agent is archived")
        if (agent.currentVersionId !== data.expectedCurrentVersionId) fail("conflict", "The current version changed since it was read")
        const version = (await atx.getAgentVersion(org, data.agentVersionId)) ?? fail("not_found", "Agent version not found")
        if (version.agentId !== data.agentId) fail("not_found", "Agent version not found")
        await atx.setAgentCurrentVersion(org, data.agentId, data.agentVersionId)
        await tx.insertEvent(org, { type: "agent.version_activated", postId: null, data: { agentId: data.agentId, agentVersionId: data.agentVersionId } })
        return { agentId: data.agentId, currentVersionId: data.agentVersionId }
      })
    }),
    archiveAgent: (ctx, raw) => command("archiveAgent", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const data = parse(input.archiveAgent, raw)
      human(ctx)
      const org = ctx.organizationId
      return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.manage", language: ANY_LANGUAGE }], async tx => {
        const atx = tx as AgentsStoreTransaction
        const agent = (await atx.lockAgent(org, data.agentId, "update")) ?? fail("not_found", "Agent not found")
        if (agent.currentVersionId !== data.expectedCurrentVersionId) fail("conflict", "The current version changed since it was read")
        if (agent.state === "archived") fail("conflict", "Agent is already archived")
        await atx.archiveAgent(org, data.agentId)
        await tx.insertEvent(org, { type: "agent.archived", postId: null, data: { agentId: data.agentId } })
        return { agentId: data.agentId, state: "archived" as const }
      })
    }),
    getAgent: (ctx, raw) => command("getAgent", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const { agentId } = parse(input.agentRef, raw)
      undelegated(ctx)
      const org = ctx.organizationId
      return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.read", language: ANY_LANGUAGE }], async tx => {
        const agent = (await (tx as AgentsStoreTransaction).getAgent(org, agentId)) ?? fail("not_found", "Agent not found")
        return { agentId: agent.id, key: agent.key, name: agent.name, description: agent.description, state: agent.state, currentVersionId: agent.currentVersionId }
      })
    }),
    listAgents: (ctx, raw) => command("listAgents", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const data = parse(input.agentList, raw)
      undelegated(ctx)
      const org = ctx.organizationId
      return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.read", language: ANY_LANGUAGE }], async tx => {
        const agents = (await (tx as AgentsStoreTransaction).listAgents(org)).slice(0, data.limit)
        return { items: agents.map(agent => ({ agentId: agent.id, key: agent.key, name: agent.name, description: agent.description, state: agent.state, currentVersionId: agent.currentVersionId })), cursor: null }
      })
    }),
    getAgentVersion: (ctx, raw) => command("getAgentVersion", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const { agentVersionId } = parse(input.agentVersionRef, raw)
      undelegated(ctx)
      const org = ctx.organizationId
      return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.read", language: ANY_LANGUAGE }], async tx => {
        const version = (await (tx as AgentsStoreTransaction).getAgentVersion(org, agentVersionId)) ?? fail("not_found", "Agent version not found")
        const model = version.model as { capability?: string }
        return {
          agentVersionId: version.id, agentId: version.agentId, number: version.number, instructions: version.instructions,
          skillVersionIds: version.skillVersionIds, tools: version.tools.map(tool => String((tool as { toolId?: string }).toolId ?? "")),
          autonomy: version.autonomy, outputs: version.outputs, limits: version.limits,
          model: { capability: model.capability ?? "" }, createdAt: version.createdAt,
        }
      })
    }),
    listSkills: (ctx, raw) => command("listSkills", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const data = parse(input.skillList, raw)
      undelegated(ctx)
      const org = ctx.organizationId
      return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.read", language: ANY_LANGUAGE }], async tx => {
        const list = (await (tx as AgentsStoreTransaction).listSkills(org)).slice(0, data.limit)
        return { items: list.map(skill => ({ skillId: skill.id, key: skill.key, name: skill.name, description: skill.description })), cursor: null }
      })
    }),
    getSkillVersion: (ctx, raw) => command("getSkillVersion", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const { skillVersionId } = parse(input.skillVersionRef, raw)
      undelegated(ctx)
      const org = ctx.organizationId
      return authorized(ctx, meter, [{ principal: actor(ctx), action: "agent.read", language: ANY_LANGUAGE }], async tx => {
        const version = (await (tx as AgentsStoreTransaction).getSkillVersion(org, skillVersionId)) ?? fail("not_found", "Skill version not found")
        return { skillVersionId: version.id, skillId: version.skillId, number: version.number, instructions: version.instructions, requiredTools: version.requiredTools, createdAt: version.createdAt }
      })
    }),
    setBudget: (ctx, raw) => command("setBudget", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const data = parse(input.budgetSet, raw)
      human(ctx)
      const org = ctx.organizationId
      const agentId = data.agentId ?? null
      const period = periodOf(now())
      const check: Check = {
        principal: actor(ctx), action: "budget.manage", language: ANY_LANGUAGE,
        ...(agentId !== null ? { agentId } : {}),
      }
      return authorized(ctx, meter, [check], async tx => {
        const atx = tx as AgentsStoreTransaction
        if (agentId !== null) {
          const known = await atx.lockAgent(org, agentId, "share")
          if (!known) fail("not_found", "Agent not found")
        }
        const scope = await atx.lockBudgetScope(org, agentId)
        const expected = scope?.limitMicros ?? null
        if (expected !== data.expectedLimitMicros) conflict("The budget changed since it was read", "The budget changed since it was read")
        const limitMicros = data.limitMicros
        if (scope === null) await atx.insertBudgetScope(org, agentId, limitMicros)
        else await atx.updateBudgetScope(org, agentId, limitMicros)
        let periodRow = await atx.getBudgetPeriod(org, agentId, period, true)
        if (periodRow === null) {
          periodRow = await atx.insertBudgetPeriod(org, agentId, period, limitMicros)
        } else {
          budgetInt(periodRow.settledMicros, "settledMicros", false)
          budgetInt(periodRow.reservedMicros, "reservedMicros", false)
          await atx.updateBudgetPeriod(org, periodRow.id, { limitMicros })
          periodRow = { ...periodRow, limitMicros }
        }
        const view = budgetView(agentId, period, limitMicros, periodRow.settledMicros, periodRow.reservedMicros)
        await tx.insertEvent(org, { type: "budget.updated", postId: null, data: { agentId, period, limitMicros } })
        return view
      })
    }),
    getBudget: (ctx, raw) => command("getBudget", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const data = parse(input.budgetGet, raw)
      human(ctx)
      const org = ctx.organizationId
      const agentId = data.agentId ?? null
      const period = data.period ?? periodOf(now())
      if (!validPeriod(period)) fail("invalid_input", "Invalid budget period", [{ path: "period", message: "Use YYYY-MM in UTC" }])
      const check: Check = {
        principal: actor(ctx), action: "budget.read", language: ANY_LANGUAGE,
        ...(agentId !== null ? { agentId } : {}),
      }
      return authorized(ctx, meter, [check], async tx => {
        const atx = tx as AgentsStoreTransaction
        if (agentId !== null) {
          const known = await atx.getAgent(org, agentId)
          if (!known) fail("not_found", "Agent not found")
        }
        const scope = await atx.getBudgetScope(org, agentId, false)
        const periodRow = await atx.getBudgetPeriod(org, agentId, period, false)
        if (periodRow) return budgetView(agentId, period, periodRow.limitMicros, periodRow.settledMicros, periodRow.reservedMicros)
        return budgetView(agentId, period, scope?.limitMicros ?? null, 0, 0)
      })
    }),
    startRun: (ctx, raw) => command("startRun", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const data = parse(input.startRun, raw)
      human(ctx)
      const org = ctx.organizationId
      const { taskInput, scope } = normalizeTaskInfo(data.task)
      const payloadHash = digest({
        agentId: data.agentId,
        ...(Object.hasOwn(data, "agentVersionId") ? { agentVersionId: data.agentVersionId } : {}),
        task: data.task,
        ...(Object.hasOwn(data, "limits") ? { limits: data.limits } : {}),
      })
      const ids: RunIdFields = {
        agentId: data.agentId,
        ...(data.agentVersionId !== undefined ? { agentVersionId: data.agentVersionId } : {}),
      }
      const checks = startRunChecks(actor(ctx), scope, ids)
      return authorized(ctx, meter, checks, async tx => {
        const atx = tx as AgentsStoreTransaction
        const existing = await atx.findRunByIntent(org, ctx.actor.id, data.intentId)
        if (existing) {
          if (existing.intentPayloadHash !== payloadHash) fail("key_conflict", "The same intent was used with a different payload")
          return { runId: existing.id, state: existing.state, agentId: existing.agentId, agentVersionId: existing.agentVersionId }
        }
        await validateTaskForRun(tx, org, scope, taskInput)
        const agent = (await atx.lockAgent(org, data.agentId, "share")) ?? fail("not_found", "Agent not found")
        if (agent.state === "archived") return conflict("agent_archived", "Agent is archived")
        const versionId = data.agentVersionId ?? agent.currentVersionId
        if (!versionId) return conflict("Agent has no current version", "Agent has no current version")
        const version = await atx.getAgentVersion(org, versionId)
        if (!version || version.agentId !== data.agentId) return fail("not_found", "Agent version not found")
        if (!version.outputs.includes(scope.taskKind)) {
          return conflict("Agent version does not output this task kind", "Agent version does not output this task kind")
        }
        const versionModel = version.model as unknown as { capability?: unknown }
        const capability = versionModel.capability
        if (typeof capability !== "string" || capability.length === 0) {
          return fail("invalid_input", "Agent version has no model capability")
        }
        const models = options.agents?.models
        let described: Awaited<ReturnType<NonNullable<ModelRegistryPort>["describe"]>> = null
        try {
          described = models ? await models.describe({ organizationId: org, capability }) : null
        } catch {
          return fail("unavailable", "The model registry could not answer; retry")
        }
        if (!described) return fail("invalid_input", "Unknown model capability", [{ path: "model.capability", message: "Not registered" }])
        const { maxOutputTokens, pricing } = described
        if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 256 || maxOutputTokens > agentLimits.maxTokensPerStep) {
          return fail("invalid_input", "Model maxOutputTokens is outside the instance ceiling", [{ path: "model.capability", message: "Out of range" }])
        }
        if (!Number.isSafeInteger(pricing?.inputMicrosPerMillion) || !Number.isSafeInteger(pricing?.outputMicrosPerMillion)
          || pricing.inputMicrosPerMillion < 0 || pricing.outputMicrosPerMillion < 0
          || pricing.inputMicrosPerMillion > agentLimits.maxPriceMicrosPerMillion
          || pricing.outputMicrosPerMillion > agentLimits.maxPriceMicrosPerMillion) {
          return fail("invalid_input", "Model pricing is outside the instance ceiling", [{ path: "model.capability", message: "Pricing out of range" }])
        }
        const frozenCapability: JsonObject = {
          capability, provider: described.provider, modelId: described.modelId,
          maxOutputTokens, pricing: { inputMicrosPerMillion: pricing.inputMicrosPerMillion, outputMicrosPerMillion: pricing.outputMicrosPerMillion },
        }
        const skills: JsonObject[] = []
        for (const skillVersionId of version.skillVersionIds) {
          const skill = (await atx.getSkillVersion(org, skillVersionId)) ?? fail("unavailable", "A frozen skill version is missing")
          // Runs keep shared references only; instructions stay only in the version catalog (R10).
          skills.push({ skillVersionId: skill.id, skillId: skill.skillId, number: skill.number })
        }
        const fixedTools: string[] = []
        const toolDescriptors: JsonObject[] = []
        for (const tool of version.tools) {
          const record = tool as Record<string, unknown>
          if (typeof record.toolId !== "string") continue
          if (record.source === "scriptum") fixedTools.push(record.toolId)
          else toolDescriptors.push(tool)
        }
        const runLimits = resolveRunLimits(version.limits, data.limits)
        const budgetScope = await atx.getBudgetScope(org, null, false)
        if (!budgetScope || budgetScope.limitMicros === null) {
          return conflict("budget_unconfigured", "The organization budget is not configured")
        }
        const runId = randomUUID()
        const createdAt = now()
        const run: RunRecord = {
          id: runId, intentId: data.intentId, intentPayloadHash: payloadHash, delegatorId: ctx.actor.id,
          delegationId: null, agentId: data.agentId, agentVersionId: versionId!, agentVersion: String(version.number),
          capability: frozenCapability, limits: runLimits as unknown as JsonObject, skills, fixedTools, toolDescriptors,
          state: "queued", endReason: null, currentAttempt: 0, taskKind: scope.taskKind, postId: scope.postId,
          sourceLanguage: scope.sourceLanguage, targetLanguage: scope.targetLanguage, readLanguages: scope.readLanguages,
          taskInput, createdAt, startedAt: null, endedAt: null, purgedAt: null, activeMs: 0, activeSince: null,
          leaseHash: null, leaseExpiresAt: null,
        }
        if (!(await atx.insertRun(org, run))) {
          const raced = await atx.findRunByIntent(org, ctx.actor.id, data.intentId)
          if (!raced || raced.intentPayloadHash !== payloadHash) return fail("key_conflict", "The same intent was used with a different payload")
          return { runId: raced.id, state: raced.state, agentId: raced.agentId, agentVersionId: raced.agentVersionId }
        }
        await atx.insertRunMemory(org, runId)
        await tx.insertEvent(org, {
          type: "run.queued", postId: null, data: { runId, agentId: data.agentId, agentVersionId: versionId! },
        })
        return { runId, state: "queued" as const, agentId: data.agentId, agentVersionId: versionId! }
      })
    }),
    getRun: (ctx, raw) => command("getRun", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const { runId } = parse(input.runRef, raw)
      human(ctx)
      const org = ctx.organizationId
      const known = await read(tx => (tx as AgentsStoreTransaction).getRun(org, runId, "read"))
      if (!known) fail("not_found", "Run not found")
      const check: Check = {
        principal: actor(ctx), action: "run.read", language: known!.targetLanguage, postId: known!.postId, ...runIdFields(known!),
      }
      const detail = await authorized(ctx, meter, [check], async tx => {
        const atx = tx as AgentsStoreTransaction
        const run = await atx.getRun(org, runId, "read")
        if (!run) fail("not_found", "Run not found")
        const attempts = await atx.listRunAttempts(org, runId)
        const steps = await atx.listRunSteps(org, runId)
        const toolCalls = await atx.listRunToolCalls(org, runId)
        const approvals = await atx.listRunApprovals(org, runId)
        const proposals = await atx.listAgentProposalsByRun(org, runId)
        return { run: run!, attempts, steps, toolCalls, approvals, proposals }
      })
      const { run, attempts, steps, toolCalls, approvals, proposals } = detail
      const scope = runScope(run)
      const ids = runIdFields(run)
      const taskDecisions = await decide(ctx, taskReadChecks(actor(ctx), scope, ids))
      const canTask = taskDecisions.every(Boolean)
      let canProposalRead = false
      if (proposals.length > 0) {
        const result = await decide(ctx, [{
          principal: actor(ctx), action: "proposal.read", language: run.targetLanguage, postId: run.postId, ...ids,
        }])
        canProposalRead = result[0] === true
      }
      const taskVisible = canTask && run.purgedAt === null
      const approvalById = new Map(approvals.map(approval => [approval.toolCallId, approval.id]))
      const aggregates = runAggregates(steps)
      const approvalViews = approvals.map(approval => ({
        approvalId: approval.id,
        toolCallId: approval.toolCallId,
        tool: approval.tool,
        effect: approval.effect,
        state: approval.state,
        actionable: approval.state === "pending" && run.state === "awaiting_approval",
        arguments: taskVisible ? approval.arguments : null,
        hidden: !taskVisible,
        decidedBy: approval.decidedBy,
        decidedAt: approval.decidedAt,
      }))
      const proposalViews = proposals.map(proposal => {
        const base: Record<string, unknown> = { proposalId: proposal.id, kind: proposal.kind, state: proposal.state }
        if (!canProposalRead) return base
        base.decidedBy = proposal.decidedBy
        if (canTask) base.result = proposal.result
        return base
      })
      const viewArguments = taskVisible && approvalViews.length > 0
        ? Object.fromEntries(approvalViews.map(approval => [approval.approvalId, approval.arguments]))
        : null
      return {
        runId: run.id,
        state: run.state,
        endReason: run.endReason,
        createdAt: run.createdAt,
        startedAt: run.startedAt,
        endedAt: run.endedAt,
        purgedAt: run.purgedAt,
        agentId: run.agentId,
        agentVersionId: run.agentVersionId,
        agentVersion: run.agentVersion,
        capability: run.capability,
        limits: run.limits,
        attempts: attempts.map(attemptView),
        steps: steps.map(stepView),
        usage: aggregates.usage,
        costMicros: aggregates.costMicros,
        toolCalls: toolCalls.map(call => ({
          toolCallId: call.toolCallId,
          tool: call.tool,
          argsHash: call.argsHash,
          situation: call.situation,
          status: call.status,
          bytes: call.bytes,
          approvalId: approvalById.get(call.toolCallId) ?? null,
        })),
        approvals: approvalViews,
        proposals: proposalViews,
        taskInput: taskVisible ? run.taskInput : null,
        arguments: viewArguments,
        hidden: !taskVisible,
      }
    }),
    listRuns: (ctx, raw) => command("listRuns", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const data = parse(input.runList, raw)
      human(ctx)
      const org = ctx.organizationId
      const decoded = data.cursor ? decodeRunsCursor(org, data.cursor) : null
      const rows = await read(tx => (tx as AgentsStoreTransaction).listRuns(org, {
        limit: data.limit + 1,
        after: decoded ? { createdAt: decoded.createdAt, id: decoded.id } : null,
        agentId: data.agentId ?? null,
        agentVersionId: data.agentVersionId ?? null,
        language: data.language ?? null,
        state: data.state ?? null,
        endReason: data.endReason ?? null,
      }))
      const examined = rows.slice(0, data.limit)
      const hasMore = rows.length > data.limit
      const last = examined.at(-1)
      const nextCursor = hasMore && last ? encodeRunsCursor(org, last.runKey, last.id) : null
      const allowed = await decide(ctx, examined.map(run => ({
        principal: actor(ctx), action: "run.read", language: run.targetLanguage, postId: run.postId, ...runIdFields(run),
      })))
      const visible = examined.filter((_, index) => allowed[index])
      const summaries = await read(async tx => {
        const atx = tx as AgentsStoreTransaction
        const items = []
        for (const run of visible) {
          const runSteps = await atx.listRunSteps(org, run.id)
          const aggregates = runAggregates(runSteps)
          const [runAttempts, runCalls, runApprovals, runProposals] = await Promise.all([
            atx.listRunAttempts(org, run.id),
            atx.listRunToolCalls(org, run.id),
            atx.listRunApprovals(org, run.id),
            atx.listAgentProposalsByRun(org, run.id),
          ])
          items.push({
            runId: run.id,
            state: run.state,
            endReason: run.endReason,
            purgedAt: run.purgedAt,
            agentId: run.agentId,
            agentVersionId: run.agentVersionId,
            agentVersion: run.agentVersion,
            usage: aggregates.usage,
            costMicros: aggregates.costMicros,
            counters: {
              attempts: runAttempts.length,
              steps: runSteps.length,
              toolCalls: runCalls.length,
              approvals: runApprovals.length,
              proposals: runProposals.length,
            },
          })
        }
        return items
      })
      return { items: summaries, cursor: nextCursor }
    }),
    cancelRun: (ctx, raw) => command("cancelRun", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const { runId } = parse(input.runRef, raw)
      human(ctx)
      const org = ctx.organizationId
      const known = await read(tx => (tx as AgentsStoreTransaction).getRun(org, runId, "read"))
      if (!known) fail("not_found", "Run not found")
      const check: Check = {
        principal: actor(ctx), action: "run.cancel", language: known!.targetLanguage, postId: known!.postId, ...runIdFields(known!),
      }
      return authorized(ctx, meter, [check], async tx => {
        const atx = tx as AgentsStoreTransaction
        const run = await atx.getRun(org, runId, "update")
        if (!run) fail("not_found", "Run not found")
        if (run!.state === "succeeded" || run!.state === "failed" || run!.state === "cancelled") {
          conflict(run!.endReason ?? "cancelled", "The run is already final")
        }
        const cancelledAt = now()
        await cancelPendingWithCalls(atx, org, runId)
        if (run!.currentAttempt > 0) await atx.endRunAttempt(org, runId, run!.currentAttempt, cancelledAt, "cancelled")
        const extraActive = run!.state === "running" && run!.activeSince !== null
          ? Math.max(0, cancelledAt.getTime() - run!.activeSince.getTime())
          : 0
        await atx.updateRun(org, runId, {
          state: "cancelled", endReason: "cancelled", endedAt: cancelledAt,
          activeMs: run!.activeMs + extraActive, activeSince: null, leaseHash: null, leaseExpiresAt: null,
        })
        await tx.insertEvent(org, { type: "run.cancelled", postId: null, data: { runId } })
        return { runId, state: "cancelled" as const }
      })
    }),
    decideApproval: (ctx, raw) => command("decideApproval", ctx, async meter => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      const data = parse(input.approvalDecision, raw)
      human(ctx)
      const org = ctx.organizationId
      const known = await read(async tx => {
        const atx = tx as AgentsStoreTransaction
        const approval = await atx.getApproval(org, data.approvalId, false)
        if (!approval) return null
        const run = await atx.getRun(org, approval.runId, "read")
        return run ? { approval, run } : null
      })
      if (!known) fail("not_found", "Approval not found")
      const { approval: knownApproval, run: knownRun } = known!
      const scope = runScope(knownRun)
      const ids = runIdFields(knownRun)
      const checks: Check[] = [
        { principal: actor(ctx), action: "run.approve", language: knownRun.targetLanguage, postId: knownRun.postId, ...ids },
        ...taskReadChecks(actor(ctx), scope, ids),
      ]
      return authorized(ctx, meter, checks, async tx => {
        const atx = tx as AgentsStoreTransaction
        const run = await atx.getRun(org, knownRun.id, "update")
        if (!run) fail("not_found", "Run not found")
        const approval = await atx.getApproval(org, data.approvalId, true)
        if (!approval || approval.runId !== run!.id) fail("not_found", "Approval not found")
        if (approval!.state !== "pending") conflict("The approval is no longer pending", "The approval is no longer pending")
        if (run!.state === "succeeded" || run!.state === "failed" || run!.state === "cancelled") {
          conflict(run!.endReason ?? "cancelled", "The run is already final")
        }
        if (run!.state !== "awaiting_approval") {
          conflict("not_awaiting_approval", "The run is not awaiting approval")
        }
        const decidedAt = now()
        await atx.decideApproval(org, data.approvalId, data.decision, ctx.actor.id, decidedAt)
        await atx.updateRunToolCall(org, run!.id, approval!.toolCallId, { situation: data.decision === "approved" ? "approved" : "denied" })
        await tx.insertEvent(org, {
          type: "approval.decided", postId: null, data: { approvalId: data.approvalId, runId: run!.id, state: data.decision },
        })
        const remaining = await atx.listRunApprovals(org, run!.id)
        if (!remaining.some(item => item.state === "pending")) {
          await atx.updateRun(org, run!.id, { state: "queued", endReason: null, leaseHash: null, leaseExpiresAt: null })
          await tx.insertEvent(org, {
            type: "run.queued", postId: null, data: { runId: run!.id, agentId: run!.agentId, agentVersionId: run!.agentVersionId },
          })
        }
        return { approvalId: data.approvalId, state: data.decision }
      })
    }),
    claimRun: (ctx, raw) => command("claimRun", ctx, async () => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      void raw
      return fail("unavailable", "Automation command is not available in this milestone")
    }),
    renewLease: (ctx, raw) => command("renewLease", ctx, async () => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      void raw
      return fail("unavailable", "Automation command is not available in this milestone")
    }),
    reserveStep: (ctx, raw) => command("reserveStep", ctx, async () => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      void raw
      return fail("unavailable", "Automation command is not available in this milestone")
    }),
    settleStep: (ctx, raw) => command("settleStep", ctx, async () => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      void raw
      return fail("unavailable", "Automation command is not available in this milestone")
    }),
    callRunTool: (ctx, raw) => command("callRunTool", ctx, async () => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      void raw
      return fail("unavailable", "Automation command is not available in this milestone")
    }),
    recordToolResult: (ctx, raw) => command("recordToolResult", ctx, async () => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      void raw
      return fail("unavailable", "Automation command is not available in this milestone")
    }),
    finishRun: (ctx, raw) => command("finishRun", ctx, async () => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      void raw
      return fail("unavailable", "Automation command is not available in this milestone")
    }),
    registerMemoryWrite: (ctx, raw) => command("registerMemoryWrite", ctx, async () => {
      if (!agentsEnabled) fail("access_denied", "Automation is disabled")
      void raw
      return fail("unavailable", "Automation command is not available in this milestone")
    }),
    purgeRun: (ctx, raw) => command("purgeRun", ctx, async meter => {
      const { runId } = parse(input.runRef, raw)
      human(ctx)
      if (!agentsStore) return fail("unavailable", "This store does not support AgentsStore")
      const org = ctx.organizationId
      const known = await read(tx => (tx as AgentsStoreTransaction).getRun(org, runId, "read"))
      if (!known) return fail("not_found", "Run not found")
      const scope = runScope(known!)
      const ids = runIdFields(known!)
      const checks: Check[] = [
        { principal: actor(ctx), action: "run.purge", language: known!.targetLanguage, postId: known!.postId, ...ids },
        ...taskReadChecks(actor(ctx), scope, ids),
      ]
      const prepared = await authorized(ctx, meter, checks, async tx => {
        const atx = tx as AgentsStoreTransaction
        const run = await atx.getRun(org, runId, "update")
        if (!run) return fail("not_found", "Run not found")
        if (run.purgedAt !== null) return { kind: "alreadyPurged" as const }
        if (!isFinalRunState(run.state)) return fail("conflict", "Run is not final")
        const policyVersion = await tx.readPolicyVersion(org)
        const result = await prepareRetention(atx, org, run, { trigger: "manual", actorId: ctx.actor.id, policyVersion, nowDate: now() })
        if (result.kind === "completed") return { kind: "alreadyPurged" as const }
        if (result.kind === "active") {
          if (result.decision.removeRequired && result.decision.removeConfirmedAt === null && !options.agents?.memory) {
            return fail("unavailable", "The host memory port is required to purge this run")
          }
          return conflict("claim", "A retention attempt is already active")
        }
        return { kind: "attempt" as const, decision: result.decision, token: result.token }
      })
      if (prepared.kind === "alreadyPurged") return { runId, purged: true as const, alreadyPurged: true }
      const outcome = await runRetentionAfterAttempt(org, runId, prepared.decision, prepared.token, now())
      if (outcome === "purged") return { runId, purged: true as const, alreadyPurged: false }
      if (outcome === "alreadyPurged") return { runId, purged: true as const, alreadyPurged: true }
      if (outcome === "unavailable") return fail("unavailable", "The memory removal could not be confirmed; retry")
      return fail("conflict", "The retention attempt was superseded")
    }),
    runDataRetention: async raw => {
      const started = performance.now()
      const finishInvocation = (outcome: TelemetryEvent["outcome"]) => {
        emitTelemetry({
          command: "runDataRetention", outcome,
          durationMs: Math.round(performance.now() - started), policyAttempts: 0, packageVersion,
        })
      }
      if (!agentsStore) return { ok: false, error: new Failure("unavailable", "This store does not support AgentsStore").error }
      try {
        let data: ReturnType<typeof parse<typeof input.retentionBatch>>
        try {
          data = parse(input.retentionBatch, raw)
        } catch (error) {
          if (error instanceof Failure) {
            finishInvocation(error.error.code)
            return { ok: false, error: error.error }
          }
          throw error
        }
        const org = data.organizationId
        const decoded = data.cursor ? decodeRetentionCursor(org, data.cursor) : null
        const cutoff = new Date(now().getTime() - agentLimits.retentionDays * 86_400_000)
        let candidates: { rows: import("./agents/contracts.ts").RetentionCandidateRecord[]; hasMore: boolean }
        try {
          candidates = await read(tx => (tx as AgentsStoreTransaction).listRetentionCandidates(org, {
            cutoff, after: decoded ? { endedAt: decoded.endedAt, id: decoded.id } : null, limit: data.limit,
          }))
        } catch (error) {
          if (error instanceof Failure && (error.error.code === "invalid_input" || error.error.code === "unavailable")) {
            finishInvocation(error.error.code)
            return { ok: false, error: error.error }
          }
          if (isTransient(error)) {
            finishInvocation("unavailable")
            return { ok: false, error: new Failure("unavailable", "Cannot list runs for retention").error }
          }
          finishInvocation("internal_error")
          throw error
        }
        const report = { purged: 0, deferred: 0, skipped: 0, unavailable: 0, internal_error: 0 }
        for (const row of candidates.rows) {
          const itemStarted = performance.now()
          let outcome: RetentionItemOutcome | "internal_error" = "skipped"
          try {
            outcome = await processRetentionItem(org, row.id, now())
          } catch (error) {
            outcome = isTransientError(error) ? "unavailable" : "internal_error"
          }
          report[outcome] += 1
          emitTelemetry({
            command: "runDataRetention.item",
            outcome: outcome === "internal_error" ? "internal_error" : outcome === "unavailable" ? "unavailable" : "ok",
            durationMs: Math.round(performance.now() - itemStarted),
            policyAttempts: 0,
            packageVersion,
          })
        }
        const last = candidates.rows.at(-1)
        const cursor = candidates.hasMore && last ? encodeRetentionCursor(org, last.retentionKey, last.id) : null
        finishInvocation("ok")
        return { ok: true, value: { ...report, cursor } }
      } catch (error) {
        if (error instanceof Failure) {
          finishInvocation(error.error.code)
          return { ok: false, error: error.error }
        }
        if (isTransient(error)) {
          finishInvocation("unavailable")
          return { ok: false, error: new Failure("unavailable", "Retention could not be completed; retry").error }
        }
        finishInvocation("internal_error")
        throw error
      }
    },
    recoverRetention: async raw => {
      if (!agentsStore) return { ok: false, error: new Failure("unavailable", "This store does not support AgentsStore").error }
      try {
        const data = parse(input.recoverRetention, raw)
        const org = data.organizationId
        const nowDate = now()
        const prepared = await store.transaction(async tx => {
          const atx = tx as AgentsStoreTransaction
          const run = await atx.getRun(org, data.runId, "update")
          if (!run) return { kind: "not_found" as const }
          const decision = await atx.getRetentionDecision(org, data.runId, true)
          if (!decision) return { kind: "not_found" as const }
          if (decision.state === "completed" || run.purgedAt !== null) return { kind: "alreadyPurged" as const }
          const claimed = await claimRetentionAttempt(atx, org, data.runId, decision.decisionId, nowDate)
          if (claimed.kind === "active") return { kind: "active" as const }
          return { kind: "attempt" as const, decision, token: claimed.token }
        })
        if (prepared.kind === "not_found") return fail("not_found", "Retention decision not found")
        if (prepared.kind === "alreadyPurged") return { ok: true as const, value: { runId: data.runId, purged: true as const, alreadyPurged: true } }
        if (prepared.kind === "active") return fail("unavailable", "An active retention attempt exists; retry later")
        const outcome = await runRetentionAfterAttempt(org, data.runId, prepared.decision, prepared.token, now())
        if (outcome === "purged") return { ok: true as const, value: { runId: data.runId, purged: true as const, alreadyPurged: false } }
        if (outcome === "alreadyPurged") return { ok: true as const, value: { runId: data.runId, purged: true as const, alreadyPurged: true } }
        return fail("unavailable", "Retention could not be completed; retry")
      } catch (error) {
        if (error instanceof Failure) return { ok: false, error: error.error }
        if (isTransient(error)) return { ok: false, error: new Failure("unavailable", "Retention could not be completed; retry").error }
        throw error
      }
    },
    reapRuns: async raw => {
      const started = performance.now()
      const finishInvocation = (outcome: TelemetryEvent["outcome"]) => {
        emitTelemetry({
          command: "reapRuns", outcome,
          durationMs: Math.round(performance.now() - started), policyAttempts: 0, packageVersion,
        })
      }
      if (!agentsStore) return { ok: false, error: new Failure("unavailable", "This store does not support AgentsStore").error }
      try {
        let data: ReturnType<typeof parse<typeof input.reapRuns>>
        try {
          data = parse(input.reapRuns, raw)
        } catch (error) {
          if (error instanceof Failure) {
            finishInvocation(error.error.code)
            return { ok: false, error: error.error }
          }
          throw error
        }
        const decoded = data.cursor ? decodeReapCursor(data.cursor) : null
        let candidates: import("./agents/contracts.ts").OrganizationRunRecord[]
        try {
          candidates = await read(tx => (tx as AgentsStoreTransaction).listRunsForReap(
            decoded ? { organizationId: decoded.organizationId, runId: decoded.runId } : null, data.limit + 1,
          ))
        } catch (error) {
          if (error instanceof Failure && (error.error.code === "invalid_input" || error.error.code === "unavailable")) {
            finishInvocation(error.error.code)
            return { ok: false, error: error.error }
          }
          if (isTransient(error)) {
            finishInvocation("unavailable")
            return { ok: false, error: new Failure("unavailable", "Cannot list runs for reap").error }
          }
          finishInvocation("internal_error")
          throw error
        }
        const examined = candidates.slice(0, data.limit)
        const hasMore = candidates.length > data.limit
        const counts = { examined: 0, processed: 0, skipped: 0, unavailable: 0, internal_error: 0 }
        for (const row of examined) {
          const itemStarted = performance.now()
          let outcome: ReapItemOutcome | "internal_error" = "skipped"
          try {
            outcome = await reapRunItem(row.organizationId, { id: row.id, agentId: row.agentId }, now())
          } catch (error) {
            outcome = isTransientError(error) ? "unavailable" : "internal_error"
          }
          counts.examined += 1
          counts[outcome] += 1
          emitTelemetry({
            command: "reapRuns.item",
            outcome: outcome === "internal_error" ? "internal_error" : outcome === "unavailable" ? "unavailable" : "ok",
            durationMs: Math.round(performance.now() - itemStarted),
            policyAttempts: 0,
            packageVersion,
          })
        }
        const last = examined.at(-1)
        const cursor = hasMore && last ? encodeReapCursor(last.organizationId, last.id) : null
        finishInvocation("ok")
        return { ok: true, value: { runs: counts, cursor } }
      } catch (error) {
        if (error instanceof Failure) {
          finishInvocation(error.error.code)
          return { ok: false, error: error.error }
        }
        if (isTransient(error)) {
          finishInvocation("unavailable")
          return { ok: false, error: new Failure("unavailable", "reapRuns could not be completed; retry").error }
        }
        finishInvocation("internal_error")
        throw error
      }
    },

    advancePolicyVersion: organizationId => store.transaction(tx => tx.advancePolicyVersion(organizationId)),
  }
}
