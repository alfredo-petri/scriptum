import { jsonSchema, tool, type ToolSet } from "ai"
import { agentPorts, type AgentPorts } from "../core/agents/capability.ts"
import type { EndReason } from "../core/agents/constants.ts"
import { AgentsCapabilityError } from "../core/agents/errors.ts"
import { descriptorHash, isFixedTool, recheckTool } from "../core/agents/tools.ts"
import type { Issue, JsonObject, JsonValue, Result, ScriptumError } from "../core/types.ts"
import { digest } from "../core/validation.ts"
import type { CreateRunToolsInput, ExternalToolResult, RunClaimSnapshot, ScriptumToolId } from "./types.ts"

const OUTPUT_BYTES = 64 * 1024
const MAX_BYTES = 2_147_483_647
/** How long an aborted call to the host may still finish what it had started. */
const ABORT_GRACE_MS = 5_000

/** A tool of the host is not the one frozen in the agent version any more. */
export class ToolChangedError extends Error {
  readonly code = "tool_changed" as const
  constructor() {
    super("A tool changed since the agent version was created")
    this.name = "ToolChangedError"
  }
}

/** The tools of a run could not be built; `code` is the one `finishRun` records, or `unavailable` to retry. */
export class RunToolsError extends Error {
  readonly code: "invalid_input" | "tool_error" | "unavailable"
  constructor(code: RunToolsError["code"], message: string) {
    super(message)
    this.name = "RunToolsError"
    this.code = code
  }
}

export function portsOf(scriptum: object): AgentPorts {
  return agentPorts(scriptum) ?? (() => { throw new AgentsCapabilityError("agents_capability_missing") })()
}

/** Repeats a worker command while Scriptum is briefly unavailable; every one of them is idempotent. */
export async function retried<T>(work: () => Promise<Result<T>>, signal?: AbortSignal): Promise<Result<T>> {
  for (let attempt = 0; ; attempt++) {
    const result = await work()
    if (result.ok || result.error.code !== "unavailable" || !result.error.retryable || attempt === 2 || signal?.aborted) return result
    await new Promise(done => setTimeout(done, 100 * 4 ** attempt))
    if (signal?.aborted) return result
  }
}

/** A command that only matters while the attempt goes on: it is neither waited for nor called again after the signal. */
export const whileActive = async <T>(work: () => Promise<Result<T>>, signal: AbortSignal | undefined): Promise<Result<T> | "aborted"> =>
  signal?.aborted ? "aborted" : abortable(retried(work, signal), signal)

const isSafeName = (id: string) => /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(id)

/**
 * Names shown to the provider: the ID itself when it is already safe, otherwise a readable prefix and a hash of the ID.
 * The same set of IDs always gives the same names, so a saved conversation stays valid in another process.
 */
export function toolAliases(ids: readonly string[]): Map<string, string> {
  const aliases = new Map<string, string>(ids.filter(isSafeName).map(id => [id, id]))
  for (const id of ids.filter(id => !isSafeName(id)).sort()) {
    const clean = id.replace(/[^A-Za-z0-9_-]/g, "_")
    const base = /^[A-Za-z]/.test(clean) ? clean : `t_${clean}`
    for (let length = 8; ; length += 8) {
      const alias = `${base.slice(0, 63 - length)}_${digest(id).slice(0, length)}`
      if (aliases.has(alias)) continue
      aliases.set(alias, id)
      break
    }
  }
  return aliases
}

const DESCRIPTIONS: Record<ScriptumToolId, string> = {
  read_task_variant: "Read the post of this task in one of its languages: the revision under work and, if you may see it, the published one.",
  propose_revision: "Propose new content for the target language. A person decides whether to use it; nothing is published.",
  propose_translation: "Propose the translation into the target language. A person decides whether to use it; nothing is published.",
}

/** What the model reads about one call: a value, or an object with `error`. */
export type ToolReply = JsonValue
const failure = (error: string, extra: JsonObject = {}): ToolReply => ({ error, ...extra })
const isFailure = (reply: unknown): reply is JsonObject => typeof reply === "object" && reply !== null && typeof (reply as JsonObject).error === "string"

/** How a call ended for the loop: something to tell the model, a person to wait for, or the end of this attempt. */
export type Mediated =
  | { reply: ToolReply }
  | { pending: true }
  | { endReason: EndReason }
  | { stop: ScriptumError }
  /** The attempt was aborted before the call reached a result; the next attempt decides it again. */
  | { aborted: true }

export interface ToolRequest {
  toolCallId: string
  tool: string
  stepIndex: number
  args?: unknown
  /** The model sent text that is not JSON. */
  notJson?: boolean
  signal?: AbortSignal | undefined
}

export type Mediation = Omit<CreateRunToolsInput, "stepIndex" | "snapshot"> & { ports: AgentPorts }

/** Size and text that the handler reported, or a plain error when they do not match. */
function checkedResult(raw: ExternalToolResult): ExternalToolResult {
  const { status, bytes, output } = (raw ?? {}) as Partial<ExternalToolResult>
  const known = status === "ok" || status === "error" || status === "timeout"
  if (!known || !Number.isSafeInteger(bytes) || bytes! < 0 || bytes! > MAX_BYTES) return { status: "error", bytes: 0 }
  if (output === undefined) return { status, bytes: bytes! }
  const exact = typeof output === "string" && Buffer.byteLength(output, "utf8") === bytes && bytes <= OUTPUT_BYTES
  return exact ? { status, bytes, output } : { status: "error", bytes: 0 }
}

/** Waits for a host call, but stops as soon as the signal aborts; a late answer is ignored. */
async function abortable<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T | "aborted"> {
  if (!signal) return work
  if (signal.aborted) return "aborted"
  const stopped = Promise.withResolvers<"aborted">()
  const stop = () => stopped.resolve("aborted")
  signal.addEventListener("abort", stop, { once: true })
  try {
    return await Promise.race([work, stopped.promise])
  } finally {
    signal.removeEventListener("abort", stop)
  }
}

/** Waits for a call to the host, with a grace period after the signal aborts. */
export async function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T | "aborted"> {
  if (!signal) return work
  let timer: NodeJS.Timeout | undefined
  const { promise: late, resolve } = Promise.withResolvers<"aborted">()
  const start = () => { timer = setTimeout(resolve, ABORT_GRACE_MS, "aborted") }
  if (signal.aborted) start()
  else signal.addEventListener("abort", start, { once: true })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", start)
  }
}

/**
 * The only way from a tool call to an effect. Scriptum authorizes, validates and records the call first; a host or MCP
 * tool runs only after `allowed`, and its result is recorded before the model sees it.
 */
export async function mediate(host: Mediation, call: ToolRequest): Promise<Mediated> {
  const { scriptum, context, runId, leaseToken, ports } = host
  const { toolCallId, tool: id, stepIndex, signal } = call
  const request = { runId, leaseToken, stepIndex, toolCallId, tool: id, ...(call.notJson ? { inputError: true } : { args: call.args }) }
  for (;;) {
    const asked = await whileActive(() => scriptum.callRunTool(context, request), signal)
    if (asked === "aborted") return { aborted: true }
    if (!asked.ok) return refused(asked.error)
    const answer = asked.value
    if (answer.kind === "denied") return { reply: { kind: "denied", reason: answer.reason } }
    if (answer.kind === "approval_required") return { pending: true }
    if (answer.kind === "executed") return { reply: answer.outcome ? { outcome: answer.outcome } : answer.result as unknown as JsonObject }
    if (signal?.aborted) return { aborted: true }
    // The answer took longer than the permission lasts: ask again instead of acting on an old decision.
    if (answer.validUntil <= ports.now()) continue
    return external(host, call, answer.idempotencyKey)
  }
}

function refused(error: ScriptumError): Mediated {
  const { code, reason, issues } = error
  if (code === "invalid_input") return { reply: failure(code, { issues: (issues ?? []) as unknown as JsonValue[] }) }
  // Without a reason the run goes on: a base that moved, an ID already used or a tool this worker may not use.
  if (reason === undefined && (code === "stale" || code === "conflict" || code === "access_denied")) return { reply: failure(code) }
  return { stop: error }
}

async function external(host: Mediation, call: ToolRequest, idempotencyKey: string): Promise<Mediated> {
  const { scriptum, context, runId, leaseToken, executeExternalTool } = host
  const { toolCallId, tool: id, signal } = call
  if (!executeExternalTool) return { reply: failure("tool_error") }
  let result: ExternalToolResult
  try {
    const raw = await untilAborted(executeExternalTool({
      organizationId: context.organizationId, runId, toolCallId, tool: id, args: call.args as JsonObject, idempotencyKey, ...(signal ? { signal } : {}),
    }), signal)
    if (raw === "aborted") return { aborted: true }
    result = checkedResult(raw)
  } catch {
    // After an abort nobody knows whether the effect happened: leave it open, so the same key is delivered again.
    if (signal?.aborted) return { aborted: true }
    // The reason stays in the host: it may hold a secret.
    result = { status: "error", bytes: 0 }
  }
  const { status, bytes, output } = result
  const recorded = await retried(() => scriptum.recordToolResult(context, { runId, leaseToken, toolCallId, status, bytes }))
  if (!recorded.ok) return refused(recorded.error)
  if (recorded.value.run.endReason) return { endReason: recorded.value.run.endReason }
  if (status === "ok") return { reply: output ?? { status, bytes } }
  return { reply: failure(status === "timeout" ? "tool_timeout" : "tool_error", output === undefined ? {} : { output }) }
}

/** What the executor needs to know about the calls of one step besides their answers. */
export interface StepTools {
  tools: ToolSet
  aliases: Map<string, string>
  /** Calls without an answer for the model: they wait for a person, or were interrupted and will be decided again. */
  unanswered: Set<string>
  /** Set by the executor before any call runs when the answer names a tool that does not exist. */
  blocked: boolean
  /** Registers a call whose arguments are not JSON; its answer is given when the SDK executes it. */
  rejectInput(alias: string, toolCallId: string, signal: AbortSignal): Promise<void>
}

/** Rechecks every frozen descriptor with the host; nothing is returned unless all of them still match. */
async function recheck(ports: AgentPorts, organizationId: string, snapshot: RunClaimSnapshot) {
  if (!snapshot.fixedTools.every(isFixedTool)) throw new RunToolsError("invalid_input", "The snapshot names an unknown tool")
  const checks = await Promise.all(snapshot.toolDescriptors.map(frozen => recheckTool(ports.tools, organizationId, frozen)))
  if (checks.includes("authoring") || snapshot.toolDescriptors.some(frozen => frozen.authoring !== false)) {
    throw new RunToolsError("invalid_input", "Authoring tools cannot be used in a run")
  }
  if (checks.includes("unavailable")) throw new RunToolsError("unavailable", "The tool registry could not answer; retry")
  const intact = snapshot.toolDescriptors.every(frozen => descriptorHash(frozen, frozen.toolId, frozen.inputSchema) === frozen.hash)
  if (!intact || checks.includes("tool_changed")) throw new ToolChangedError()
}

export async function buildStepTools(input: CreateRunToolsInput, onStop: (stop: { error: ScriptumError } | { crash: unknown } | { endReason: EndReason }) => void): Promise<StepTools> {
  const { snapshot, stepIndex } = input
  const ports = portsOf(input.scriptum)
  await recheck(ports, input.context.organizationId, snapshot)
  if (snapshot.toolDescriptors.length > 0 && !input.executeExternalTool) {
    throw new RunToolsError("tool_error", "executeExternalTool is required: the agent version has host or MCP tools")
  }
  const host: Mediation = { ...input, ports }
  const descriptors = new Map(snapshot.toolDescriptors.map(frozen => [frozen.toolId, frozen]))
  const aliases = toolAliases([...snapshot.fixedTools, ...descriptors.keys()])
  const unanswered = new Set<string>()
  const seen = new Set<string>()
  const rejected = new Map<string, ToolReply>()
  const stopped = () => new Error("The run stopped")

  async function answer(call: ToolRequest): Promise<ToolReply> {
    let outcome: Mediated
    try {
      outcome = await mediate(host, call)
    } catch (crash) {
      unanswered.add(call.toolCallId)
      onStop({ crash })
      throw stopped()
    }
    if ("reply" in outcome) return outcome.reply
    unanswered.add(call.toolCallId)
    if ("pending" in outcome) return { status: "approval_required" }
    if ("endReason" in outcome) onStop(outcome)
    if ("stop" in outcome) onStop({ error: outcome.stop })
    throw stopped()
  }

  const step: StepTools = {
    tools: {}, aliases, unanswered, blocked: false,
    async rejectInput(alias, toolCallId, signal) {
      if (seen.has(toolCallId)) return
      seen.add(toolCallId)
      rejected.set(toolCallId, await answer({ toolCallId, tool: aliases.get(alias)!, stepIndex, notJson: true, signal }))
    },
  }
  for (const [alias, id] of aliases) {
    const description = isFixedTool(id) ? DESCRIPTIONS[id] : descriptors.get(id)!.description
    step.tools[alias] = tool({
      ...(description === undefined ? {} : { description }),
      // Without `validate` the SDK forwards any JSON, so Scriptum is the one that refuses and counts a bad call.
      inputSchema: jsonSchema(isFixedTool(id) ? ports.toolSchema(id) : descriptors.get(id)!.inputSchema),
      async execute(args: unknown, { toolCallId, abortSignal }): Promise<ToolReply> {
        if (step.blocked) throw stopped()
        const known = rejected.get(toolCallId)
        if (known !== undefined) return known
        // Two calls with one ID cannot be told apart later, so only the first one counts.
        if (seen.has(toolCallId)) return failure("conflict")
        seen.add(toolCallId)
        return answer({ toolCallId, tool: id, stepIndex, args, signal: abortSignal })
      },
      toModelOutput: ({ output }) => isFailure(output) ? { type: "error-json", value: output }
        : typeof output === "string" ? { type: "text", value: output } : { type: "json", value: output as JsonValue },
    })
  }
  return step
}

/**
 * Tools of one step for the AI SDK: only the ones frozen in the agent version, each behind `callRunTool`. Rejects with
 * `ToolChangedError`, or with an error whose `code` is `invalid_input` for an authoring tool, before returning any tool.
 */
export async function createRunTools(input: CreateRunToolsInput): Promise<ToolSet> {
  return (await buildStepTools(input, () => {})).tools
}
