import { generateText, isStepCount, wrapLanguageModel, type LanguageModel, type ModelMessage } from "ai"
import type { AgentPorts } from "../core/agents/capability.ts"
import { END_REASONS, MAX_TOKENS_PER_STEP, type EndReason } from "../core/agents/constants.ts"
import type { ClaimedRun, FinishRunInput, RunOutcome, SettleStepInput, TokenUsage } from "../core/agents/views.ts"
import type { ScriptumError, TranslationUsage } from "../core/types.ts"
import {
  briefing, callIndex, instructionsOf, progressNote, reminder, restored, restoredCall, results, savable, withoutUnanswered, type Answer, type SavedConversation,
} from "./conversation.ts"
import {
  buildStepTools, mediate, portsOf, retried, RunToolsError, toolAliases, ToolChangedError, untilAborted, whileActive, type Mediated, type StepTools,
} from "./tools.ts"
import type { ScriptumAgentRunOptions, ScriptumAgentRunResult } from "./types.ts"

/** Consecutive model calls without an answer that end the run; an answer starts the count again. */
const MAX_FAILURES = 3
/** First wait after such a call; it doubles with every consecutive one. */
const FAILURE_DELAY_MS = 1_000
/** A provider that asks for a longer wait stops the attempt instead of holding the worker. */
const MAX_WAIT_MS = 60_000
const LONGEST_WAIT_MS = 31_536_000_000
/** The provider refused the request before working on it. */
const REFUSED_STATUS = new Set<unknown>([429, 503, 529])
/** The request never left: there was no connection to send it on. */
const UNSENT_CODES = new Set<unknown>(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"])
/** Shortest lease that Scriptum grants: the first renewal cannot wait for more than a part of it. */
const SHORTEST_LEASE_MS = 10_000
const MAX_TIMER_MS = 2_147_483_647

type Ending = Pick<ScriptumAgentRunResult, "outcome" | "code" | "endReason" | "retryAt">
type FinishCode = NonNullable<FinishRunInput["code"]>
type Model = Exclude<LanguageModel, string>

const isEndReason = (reason: string): reason is EndReason => (END_REASONS as readonly string[]).includes(reason)
const over = (endReason: EndReason, code?: string): Ending => ({
  outcome: endReason === "completed" ? "succeeded" : endReason === "cancelled" ? "cancelled" : "failed", endReason, ...(code ? { code } : {}),
})
function refusal({ code, reason }: ScriptumError): Ending {
  if (reason === "awaiting_approval") return { outcome: "awaiting_approval" }
  return reason !== undefined && isEndReason(reason) ? over(reason) : { outcome: "failed", code: reason ?? code }
}

/**
 * Why a model call had no answer. `refused` certainly cost nothing; `ambiguous` may have been charged; `permanent` will
 * not go away by itself.
 */
interface Failure { kind: "refused" | "ambiguous" | "permanent"; retryAfterMs: number }

function failureOf(error: unknown, now: Date): Failure {
  const { isRetryable, statusCode, cause, responseHeaders } = (error ?? {}) as { isRetryable?: unknown; statusCode?: unknown; cause?: unknown; responseHeaders?: Record<string, string> }
  if (!(error instanceof Error) || isRetryable !== true) return { kind: "permanent", retryAfterMs: 0 }
  const refused = REFUSED_STATUS.has(statusCode) || (statusCode === undefined && UNSENT_CODES.has((cause as { code?: unknown } | undefined)?.code))
  return { kind: refused ? "refused" : "ambiguous", retryAfterMs: Math.min(retryAfter(responseHeaders ?? {}, now), LONGEST_WAIT_MS) }
}

/** `retry-after-ms`, or `retry-after` in seconds or as an HTTP date; 0 when the provider asked for nothing. */
function retryAfter(headers: Record<string, string>, now: Date): number {
  const header = (name: string) => Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1]?.trim() ?? ""
  const isNumber = (text: string) => /^\d+(\.\d+)?$/.test(text)
  const [ms, after] = [header("retry-after-ms"), header("retry-after")]
  if (isNumber(ms)) return Number(ms)
  if (isNumber(after)) return Number(after) * 1_000
  const date = /^[A-Za-z]/.test(after) ? Date.parse(after) : Number.NaN
  return Number.isNaN(date) ? 0 : Math.max(0, date - now.getTime())
}

const tokens = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_TOKENS_PER_STEP ? value : null
const aboveAbsoluteCeiling = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > MAX_TOKENS_PER_STEP

const FINISH_REASONS: readonly string[] = ["stop", "length", "content-filter", "tool-calls", "error", "other"]
const finishReasonOf = (reason: string) => (FINISH_REASONS.includes(reason) ? reason : "other") as SettleStepInput["finishReason"]

/**
 * Input tokens of a step, from the size of what is sent. Text takes three to four bytes per token, so two leave room for
 * dense scripts and the format of the provider; only the output of the step has an exact ceiling.
 */
const estimateTokens = (sent: unknown) => Math.ceil(Buffer.byteLength(JSON.stringify(sent), "utf8") / 2)

/** One model call of a step as it really happened, whatever the SDK does with the answer afterwards. */
interface ModelCall {
  answered: boolean
  usage: TokenUsage | null
  durationMs: number
  unusableUsage: boolean
  /** The answer ends the work of the model: it stopped and asked for nothing. */
  final: boolean
  /** Some request of this step may have been charged. */
  exposed: boolean
  /** Last call without an answer; null while a call is out. */
  failure: Failure | null
}

class Attempt {
  readonly controller = new AbortController()
  readonly options: ScriptumAgentRunOptions
  readonly ports: AgentPorts
  claim!: ClaimedRun
  /** Why this attempt stopped before the run said so. */
  halted: Ending | null = null
  crash: { error: unknown } | null = null
  outOfTime = false
  /** Consecutive calls without an answer. */
  failures = 0
  steps = 0
  usage: TranslationUsage | null = null
  /** Last answered step: its entry is the one that the next attempt loads. */
  answeredStep: number | null = null
  /** The conversation holds the output of a tool that no entry has; Scriptum never keeps outputs. */
  unsavedOutput = false
  private beat: NodeJS.Timeout | undefined
  private deadline: NodeJS.Timeout | undefined
  private leaseUntil = 0
  private renewing: Promise<unknown> = Promise.resolve()

  constructor(options: ScriptumAgentRunOptions, ports: AgentPorts) {
    this.options = options
    this.ports = ports
  }

  get signal() { return this.controller.signal }
  get lease() { return { runId: this.options.runId, leaseToken: this.claim.leaseToken } }

  halt(ending: Ending) {
    if (!this.halted || (ending.endReason && !this.halted.endReason)) this.halted = ending
    this.controller.abort()
  }

  /** How a stopped attempt ends. Past the deadline the run has nothing to wait for, so it ends too. */
  async stopped(): Promise<Ending> {
    return this.outOfTime ? this.finish("worker_error") : this.halted ?? { outcome: "failed" }
  }

  /** Wait before the next call to the provider: it grows, and is never shorter than the one that the provider asked for. */
  waitMs({ retryAfterMs }: Failure) { return Math.max(retryAfterMs, FAILURE_DELAY_MS * 2 ** (this.failures - 1)) }

  /** Leaves the run to a later attempt, which nobody can start before the provider accepts calls again. */
  async holdUntil(until: Date): Promise<Ending> {
    this.stopClock()
    await this.renewing
    const held = await retried(() => this.ports.holdLease(this.options.context, { ...this.lease, until }))
    return held.ok ? { outcome: "failed", code: "retry_later", retryAt: held.value.leaseExpiresAt } : refusal(held.error)
  }

  /** Waits for a host port, but not past the end of the attempt. */
  async orAbort<T>(work: Promise<T>): Promise<T> {
    const aborted = Promise.withResolvers<never>()
    const stop = () => aborted.reject(new Error("The run stopped"))
    if (this.signal.aborted) stop()
    this.signal.addEventListener("abort", stop, { once: true })
    try {
      return await Promise.race([work, aborted.promise])
    } finally {
      this.signal.removeEventListener("abort", stop)
    }
  }
  async pause(ms: number) {
    const { promise, resolve } = Promise.withResolvers<void>()
    const timer = setTimeout(resolve, ms)
    try {
      await this.orAbort(promise)
    } finally {
      clearTimeout(timer)
    }
  }

  /** Keeps the lease while a model or a tool works, and learns there of a cancellation or a revocation. */
  startClock() {
    this.leaseUntil = this.ports.now().getTime() + SHORTEST_LEASE_MS
    this.armDeadline(this.claim.activeTimeRemainingMs)
    this.armBeat(SHORTEST_LEASE_MS / 5)
  }
  stopClock() {
    clearTimeout(this.beat)
    clearTimeout(this.deadline)
    this.beat = this.deadline = undefined
  }
  private armDeadline(remainingMs: number) {
    clearTimeout(this.deadline)
    const expiresAt = performance.now() + remainingMs
    const arm = () => {
      const left = expiresAt - performance.now()
      if (left <= 0) {
        this.outOfTime = true
        this.halt({ outcome: "failed", code: "deadline" })
        return
      }
      this.deadline = setTimeout(arm, Math.min(left, MAX_TIMER_MS))
    }
    arm()
  }
  private armBeat(delayMs: number) {
    clearTimeout(this.beat)
    this.beat = setTimeout(() => {
      this.renewing = this.renew().catch(error => {
        this.crash ??= { error }
        this.halt({ outcome: "failed" })
      })
    }, Math.min(delayMs, MAX_TIMER_MS))
  }
  private async renew() {
    const timer = this.beat
    const renewed = await whileActive(() => this.options.scriptum.renewLease(this.options.context, this.lease), this.signal)
    if (renewed === "aborted" || this.beat !== timer || this.halted) return
    // Instants come from the clock of the instance, so they are compared with the same clock.
    const now = this.ports.now().getTime()
    if (!renewed.ok) {
      if (renewed.error.code === "unavailable" && now < this.leaseUntil) return this.armBeat(1_000)
      return this.halt(refusal(renewed.error))
    }
    this.leaseUntil = renewed.value.leaseExpiresAt.getTime()
    this.armBeat(Math.max(1_000, (this.leaseUntil - now) / 3))
    this.armDeadline(renewed.value.activeTimeRemainingMs)
  }

  /** `finishRun` for a run that is still ours; if it ended meanwhile, its own reason wins. */
  async finish(code?: FinishCode): Promise<Ending> {
    this.stopClock()
    const { scriptum, context } = this.options
    const finished = await retried(() => scriptum.finishRun(context, { ...this.lease, ...(code ? { outcome: "failed", code } : { outcome: "succeeded" }) }))
    return finished.ok ? over(finished.value.endReason, code) : refusal(finished.error)
  }

  /** Charges the step once. A final state in the answer is the end of the run: nothing is written after it. */
  async settle(stepIndex: number, call: ModelCall, finishReason: SettleStepInput["finishReason"]): Promise<RunOutcome | ScriptumError> {
    const { scriptum, context } = this.options
    const { usage, durationMs } = call
    const settled = await retried(() => scriptum.settleStep(context, { ...this.lease, stepIndex, usage, durationMs, finishReason }))
    if (!settled.ok) return settled.error
    this.steps += 1
    const total = this.usage ?? { inputTokens: 0, outputTokens: 0, costMicros: 0, durationMs: 0 }
    this.usage = {
      inputTokens: total.inputTokens + (usage?.inputTokens ?? 0), outputTokens: total.outputTokens + (usage?.outputTokens ?? 0),
      costMicros: total.costMicros + (settled.value.costMicros ?? 0), durationMs: total.durationMs + durationMs,
    }
    return settled.value.run
  }

  result(ending: Ending): ScriptumAgentRunResult {
    return { ...ending, steps: this.steps, ...(this.usage ? { usage: this.usage } : {}) }
  }
}

/** The model of the host. It repeats what the provider refused, and takes the usage of the answer before any tool can fail. */
function meteredModel(attempt: Attempt, model: Model, call: ModelCall, onAnswer: (toolNames: string[]) => void) {
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      async wrapGenerate({ doGenerate }) {
        const started = performance.now()
        try {
          for (;;) {
            attempt.signal.throwIfAborted()
            call.failure = null
            call.exposed = true
            let answer
            try {
              answer = await attempt.orAbort(Promise.resolve(doGenerate()))
            } catch (error) {
              if (attempt.signal.aborted) throw error
              call.failure = failureOf(error, attempt.ports.now())
              attempt.failures += 1
              if (call.failure.kind !== "refused") throw error
              call.exposed = false
              if (attempt.failures === MAX_FAILURES || call.failure.retryAfterMs > MAX_WAIT_MS) throw error
              await attempt.pause(attempt.waitMs(call.failure))
              continue
            }
            const raw = [answer.usage?.inputTokens?.total, answer.usage?.outputTokens?.total] as const
            const [inputTokens, outputTokens] = [tokens(raw[0]), tokens(raw[1])]
            const toolNames = answer.content.flatMap(part => part.type === "tool-call" ? [part.toolName] : [])
            call.answered = true
            attempt.failures = 0
            call.usage = inputTokens === null || outputTokens === null ? null : { inputTokens, outputTokens }
            // Above the absolute ceiling the real value cannot be recorded: charge the reservation as unknown usage and end the run.
            call.unusableUsage = raw.some(aboveAbsoluteCeiling)
            if (call.unusableUsage) throw new Error("The provider reported usage above the absolute ceiling")
            call.final = answer.finishReason.unified === "stop" && toolNames.length === 0
            onAnswer(toolNames)
            return answer
          }
        } finally {
          call.durationMs = Math.round(performance.now() - started)
        }
      },
    },
  })
}

/** Only the exact model that the run froze; a name for a gateway or another model is refused. */
function resolvedModel({ resolveModel }: ScriptumAgentRunOptions, { snapshot }: ClaimedRun): Model | null {
  try {
    const model = resolveModel.languageModel(snapshot.model)
    if (typeof model !== "object" || model === null || model.provider !== snapshot.model.provider || model.modelId !== snapshot.model.modelId) return null
    // Adapting an older specification makes the SDK log a warning that no option silences: once here, not once per step.
    return wrapLanguageModel({ model, middleware: [] })
  } catch {
    return null
  }
}

/** Conversation kept by the host under the fence of this attempt; without it the run restarts from its progress. */
async function openMemory(attempt: Attempt) {
  const { ports, claim, options } = attempt
  const scope = { organizationId: options.context.organizationId, runId: options.runId, memoryEpoch: claim.memoryEpoch }
  const { memory } = ports
  if (!memory) return null
  try {
    await attempt.orAbort(memory.fence(scope))
  } catch {
    return null
  }
  return {
    async load(stepIndex: number) {
      try {
        return restored(await attempt.orAbort(memory.load({ ...scope, stepIndex })))
      } catch {
        return null
      }
    },
    /**
     * Declares the write first, so retention knows there is something to remove. A save that crosses the seal or a newer
     * attempt is refused by the epoch in the storage of the host; losing it only costs a restart. A worker that is being
     * stopped still saves: the step is about to be settled, and the next attempt looks for its entry.
     */
    async save(stepIndex: number, conversation: SavedConversation) {
      const declared = await retried(() => options.scriptum.registerMemoryWrite(options.context, { ...attempt.lease, attempt: claim.attempt }))
      if (!declared.ok) return
      const saving = async () => memory.save({ ...scope, stepIndex, messages: savable(conversation), memoryEpoch: declared.value.memoryEpoch })
      await untilAborted(saving(), attempt.signal).catch(() => {})
    },
  }
}
type Memory = Awaited<ReturnType<typeof openMemory>>

/** How the attempt ends when a call, asked outside a model call, has no reply for the model. */
async function endingOf(attempt: Attempt, outcome: Exclude<Mediated, { reply: unknown }>): Promise<Ending> {
  if ("endReason" in outcome) return over(outcome.endReason)
  if ("stop" in outcome) return refusal(outcome.stop)
  return "pending" in outcome ? { outcome: "awaiting_approval" } : attempt.stopped()
}

/** Rebuilds the conversation and finishes the calls that a person decided, before any new model call. */
async function resume(attempt: Attempt, memory: Memory): Promise<ModelMessage[] | Ending> {
  const { claim, options, ports } = attempt
  const { progress, snapshot } = claim
  const aliases = toolAliases([...snapshot.fixedTools, ...snapshot.toolDescriptors.map(({ toolId }) => toolId)])
  const names = new Map([...aliases].map(([alias, id]) => [id, alias]))
  const name = (id: string) => names.get(id) ?? id
  const last = attempt.answeredStep = progress.lastSettledStepIndex ?? null
  const saved = last === null ? null : await memory?.load(last) ?? null
  // An earlier worker stopped between the final answer and the end of the run.
  if (saved?.done) return attempt.finish()
  const messages = saved?.messages ?? []
  const { asked, answered } = callIndex(messages)

  const open: Answer[] = []
  const lost: ModelMessage[] = []
  for (const call of progress.toolCalls) {
    const { toolCallId, tool, situation, status, bytes, argsCanonical, stepIndex = 0 } = call
    const shown = asked.get(toolCallId)
    if (answered.has(toolCallId)) continue
    if (!shown && situation !== "approved" && situation !== "denied" && situation !== "expired") continue
    if (situation === "executed" && status !== null) {
      // Recorded by an attempt that died before the model read it; Scriptum never keeps the output.
      open.push({ toolCallId, toolName: name(tool), reply: { status, bytes, note: "The output was not kept" } })
      continue
    }
    const outcome = await mediate({ ...options, ...attempt.lease, ports }, { toolCallId, tool, stepIndex, args: argsCanonical ?? shown?.input, signal: attempt.signal })
    if (!("reply" in outcome)) return endingOf(attempt, outcome)
    attempt.unsavedOutput = true
    if (shown) open.push({ toolCallId, toolName: name(tool), reply: outcome.reply })
    else if (argsCanonical) lost.push(restoredCall(toolCallId, name(tool), argsCanonical), results([{ toolCallId, toolName: name(tool), reply: outcome.reply }]))
  }
  for (const [toolCallId, { toolName }] of asked) {
    if (!answered.has(toolCallId) && !open.some(answer => answer.toolCallId === toolCallId)) open.push({ toolCallId, toolName, reply: { error: "not_executed" } })
  }
  const shown = new Set([...asked.keys(), ...progress.toolCalls.flatMap(call => call.situation === "approved" ? [call.toolCallId] : [])])
  const reads = new Set(["read_task_variant", ...snapshot.toolDescriptors.flatMap(({ toolId, effect }) => effect === "read" ? [toolId] : [])])
  const note = progressNote(progress, shown, { name, isRead: id => reads.has(id) })
  if (!saved) return [briefing(claim, note), ...lost]
  return [...messages, ...(open.length > 0 ? [results(open)] : []), ...lost, ...(note ? [reminder(note)] : [])]
}

/** One reservation, one model call with its tools and one settlement. Returns how the attempt ends, or null to go on. */
async function runStep(attempt: Attempt, model: Model, memory: Memory, messages: ModelMessage[], stepIndex: number): Promise<Ending | null> {
  const { options, claim, ports } = attempt
  let step: StepTools
  try {
    step = await attempt.orAbort(buildStepTools({ ...options, ...attempt.lease, stepIndex, snapshot: claim.snapshot }, stop => {
      if ("endReason" in stop) return attempt.halt(over(stop.endReason))
      if ("crash" in stop) attempt.crash ??= { error: stop.crash }
      attempt.halt("error" in stop ? refusal(stop.error) : { outcome: "failed" })
    }))
  } catch (error) {
    if (attempt.signal.aborted) return attempt.stopped()
    if (error instanceof ToolChangedError) return attempt.finish("tool_changed")
    if (!(error instanceof RunToolsError)) throw error
    // The registry may answer the next attempt; the run stays queued for it.
    return error.code === "unavailable" ? { outcome: "failed", code: "unavailable" } : attempt.finish(error.code)
  }
  const instructions = instructionsOf(claim)
  const schemas = await Promise.all(Object.values(step.tools).map(({ description, inputSchema }) => [description, (inputSchema as { jsonSchema: unknown }).jsonSchema]))
  const estimatedInputTokens = estimateTokens([instructions, messages, schemas])
  if (estimatedInputTokens > ports.maxTokensPerStep) return attempt.finish("model_error")
  if (attempt.signal.aborted) return attempt.stopped()
  const call: ModelCall = { answered: false, usage: null, durationMs: 0, unusableUsage: false, final: false, exposed: false, failure: null }
  const reserving = retried(() => options.scriptum.reserveStep(options.context, { ...attempt.lease, stepIndex, estimatedInputTokens }), attempt.signal)
  const reserved = await untilAborted(reserving, attempt.signal)
  if (reserved === "aborted") {
    // The answer takes longer than a worker can wait to stop: the step is given back when it arrives.
    void reserving.then(late => late.ok ? unanswered(attempt, stepIndex, call) : null).catch(() => {})
    return attempt.stopped()
  }
  if (!reserved.ok) return attempt.signal.aborted && reserved.error.code === "unavailable" ? attempt.stopped() : refusal(reserved.error)
  const keep = () => keepOutput(attempt, memory, messages)
  if (attempt.signal.aborted) return unanswered(attempt, stepIndex, call, keep)

  let unknownTool = false
  const generated = await generateText({
    model: meteredModel(attempt, model, call, names => {
      // Decided on the whole answer, before the SDK runs any of its calls.
      unknownTool = names.some(name => !step.aliases.has(name))
      step.blocked = unknownTool
    }),
    ...(instructions === "" ? {} : { instructions }), messages,
    ...(step.aliases.size > 0 ? { tools: step.tools } : {}),
    maxOutputTokens: reserved.value.grantedMaxOutputTokens, maxRetries: 0, stopWhen: isStepCount(1), abortSignal: attempt.signal,
    async repairToolCall({ toolCall }) {
      if (unknownTool || !step.aliases.has(toolCall.toolName)) return null
      await step.rejectInput(toolCall.toolName, toolCall.toolCallId, attempt.signal)
      return { ...toolCall, input: "{}" }
    },
    // Prompts and answers belong to the host: no global integration or logger of the SDK receives them.
    telemetry: { isEnabled: false }, onWarning: () => {},
  }).catch(() => null)

  if (!call.answered) return unanswered(attempt, stepIndex, call, keep)

  const finishReason = call.unusableUsage ? "error" : call.final ? "stop" : generated ? finishReasonOf(generated.finishReason) : "other"
  if (generated) messages.push(...withoutUnanswered(generated.response.messages, step.unanswered))
  try {
    if (!attempt.halted?.endReason && finishReason !== "error") await memory?.save(stepIndex, { messages, done: call.final })
  } catch (error) {
    attempt.crash ??= { error }
  }
  // The usage of an answer is real even if the run was cancelled, revoked or stopped, or a defect appeared, meanwhile.
  const run = await attempt.settle(stepIndex, call, finishReason).catch(error => { throw attempt.crash ? attempt.crash.error : error })
  if (attempt.crash) throw attempt.crash.error
  if ("code" in run) return attempt.halted ?? refusal(run)
  attempt.answeredStep = stepIndex
  attempt.unsavedOutput = false
  if (run.state === "awaiting_approval") return { outcome: "awaiting_approval" }
  if (run.endReason) return over(run.endReason, run.endReason === "worker_failed" ? "model_error" : undefined)
  // The work is done: a worker that is being stopped still says so, instead of leaving one write to the next attempt.
  if (call.final && !attempt.halted?.endReason) return attempt.finish()
  if (attempt.halted) return attempt.stopped()
  if (unknownTool) return attempt.finish("tool_error")
  if (!generated) return attempt.finish("invalid_output")
  // An answer cut short may name calls that never ran; going on would leave them without a result.
  if (generated.toolCalls.length === 0 || (finishReason !== "stop" && finishReason !== "tool-calls")) return attempt.finish("invalid_output")

  // The run did not stop for these approvals, so they expired while the step was open: the model has to know.
  const open: Answer[] = []
  for (const { toolCallId, toolName, input } of generated.toolCalls) {
    if (!step.unanswered.has(toolCallId)) continue
    const outcome = await mediate({ ...options, ...attempt.lease, ports }, { toolCallId, tool: step.aliases.get(toolName)!, stepIndex, args: input, signal: attempt.signal })
    if (!("reply" in outcome)) return endingOf(attempt, outcome)
    open.push({ toolCallId, toolName, reply: outcome.reply })
  }
  if (open.length > 0) {
    messages.push(results(open))
    attempt.unsavedOutput = true
  }
  return null
}

/** Adds to the entry of the last answered step what tools returned after it, before this attempt leaves the run to the next one. */
async function keepOutput(attempt: Attempt, memory: Memory, messages: ModelMessage[]) {
  if (memory && attempt.unsavedOutput && attempt.answeredStep !== null) await memory.save(attempt.answeredStep, { messages, done: false })
}

/**
 * Closes a step that the provider never answered, as the state table of spec 004 says. What it certainly refused is
 * settled with zero tokens, its real usage, which gives the reservation back; what may have been charged costs the
 * reserved value once.
 */
async function unanswered(attempt: Attempt, stepIndex: number, call: ModelCall, keep: () => Promise<void> = async () => {}): Promise<Ending | null> {
  const { failure } = call
  const { limits } = attempt.claim.snapshot
  const failedAt = attempt.ports.now()
  if (!call.exposed) call.usage = { inputTokens: 0, outputTokens: 0 }
  if (attempt.halted && !attempt.outOfTime) {
    // A call that was out when the attempt stopped is left to `reapRuns`: its cost is unknown and nobody waits for it.
    if (!failure && call.exposed) {
      if (attempt.crash) throw attempt.crash.error
      return attempt.halted
    }
    const run = await attempt.settle(stepIndex, call, "other").catch(error => { throw attempt.crash ? attempt.crash.error : error })
    if (attempt.crash) throw attempt.crash.error
    if ("endReason" in run && run.endReason) return over(run.endReason)
    if (!attempt.halted.endReason && !("code" in run)) await keep()
    return attempt.halted
  }
  const long = failure !== null && failure.retryAfterMs > MAX_WAIT_MS
  const gaveUp = !failure || failure.kind === "permanent" || attempt.failures >= MAX_FAILURES || (long && attempt.claim.attempt >= limits.maxAttempts)
  const run = await attempt.settle(stepIndex, call, !attempt.outOfTime && gaveUp ? "error" : "other")
  if ("code" in run) return refusal(run)
  if (run.endReason) return over(run.endReason, run.endReason === "worker_failed" ? "model_error" : undefined)
  if (attempt.halted || !failure) return attempt.stopped()
  // Without a step left there is nothing to wait for: the next reservation ends the run.
  if (stepIndex + 1 >= limits.maxSteps) return null
  if (long) {
    await keep()
    return attempt.holdUntil(new Date(failedAt.getTime() + failure.retryAfterMs))
  }
  await attempt.pause(attempt.waitMs(failure)).catch(() => {})
  if (!attempt.signal.aborted) return null
  const ending = await attempt.stopped()
  if (!ending.endReason) await keep()
  return ending
}

async function execute(attempt: Attempt): Promise<Ending> {
  const { options } = attempt
  if (attempt.halted) return attempt.halted
  const claimed = await whileActive(() => options.scriptum.claimRun(options.context, {
    runId: options.runId, ...(options.leaseMs === undefined ? {} : { leaseMs: options.leaseMs }),
  }), attempt.signal)
  if (claimed === "aborted") return attempt.stopped()
  if (!claimed.ok) return refusal(claimed.error)
  attempt.claim = claimed.value
  attempt.startClock()

  const model = resolvedModel(options, attempt.claim)
  if (!model) return attempt.finish("model_error")
  if (attempt.claim.snapshot.toolDescriptors.length > 0 && !options.executeExternalTool) return attempt.finish("tool_error")
  const memory = await openMemory(attempt)
  const messages = await resume(attempt, memory)
  if (!Array.isArray(messages)) return messages
  for (let stepIndex = attempt.claim.progress.nextStepIndex; ; stepIndex++) {
    if (attempt.halted) return attempt.stopped()
    const ending = await runStep(attempt, model, memory, messages, stepIndex)
    if (ending) return ending
  }
}

/**
 * Runs one attempt of a run on the AI SDK: claims it, resumes the approved calls and repeats reserve, model, tools and
 * settle until the run ends, waits for a person or stops being ours. It never accepts a proposal nor publishes.
 */
export async function runScriptumAgent(options: ScriptumAgentRunOptions): Promise<ScriptumAgentRunResult> {
  const attempt = new Attempt(options, portsOf(options.scriptum))
  const { signal, cancellation, context, runId } = options
  const unwatch = cancellation.watch({
    organizationId: context.organizationId, runId, onCancel: () => attempt.halt({ outcome: "cancelled", endReason: "cancelled" }),
  })
  const stop = () => attempt.halt({ outcome: "cancelled" })
  if (signal?.aborted) stop()
  signal?.addEventListener("abort", stop, { once: true })
  try {
    const ending = await execute(attempt)
    if (attempt.crash) throw attempt.crash.error
    return attempt.result(ending)
  } finally {
    attempt.stopClock()
    signal?.removeEventListener("abort", stop)
    unwatch()
  }
}
