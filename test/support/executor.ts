import { vi } from "vitest"
import { MockLanguageModelV4 } from "ai/test"
import { runScriptumAgent, type ExternalToolCall, type ExternalToolResult, type ScriptumAgentRunOptions } from "../../src/ai/index.ts"
import type { RunMemoryPort } from "../../src/index.ts"
import { unitModel, type AgentsWorld, type Fixture } from "./agents.ts"

export type CallOptions = Parameters<MockLanguageModelV4["doGenerate"]>[0]
export type Answer = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>
type Turn = Answer | ((options: CallOptions) => Answer | Promise<Answer>)
type Finish = Answer["finishReason"]["unified"]

export function answer(content: Answer["content"], finish: Finish, tokens: { input?: number | undefined; output?: number | undefined } = { input: 100, output: 50 }): Answer {
  return {
    content, finishReason: { unified: finish, raw: undefined }, warnings: [],
    usage: {
      inputTokens: { total: tokens.input, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: tokens.output, text: undefined, reasoning: undefined },
    },
  }
}
export const say = (text = "Done", finish: Finish = "stop") => answer([{ type: "text", text }], finish)
/** Calls as `[toolCallId, toolName, input]`; a string input is sent as it is, valid JSON or not. */
export const ask = (...calls: [string, string, unknown][]) => answer(calls.map(([toolCallId, toolName, input]) => ({
  type: "tool-call" as const, toolCallId, toolName, input: typeof input === "string" ? input : JSON.stringify(input),
})), "tool-calls")

/** A model that answers one turn per call; a call beyond the script fails the test. */
export function scripted(...turns: Turn[]) {
  const model: MockLanguageModelV4 = new MockLanguageModelV4({
    provider: unitModel.provider, modelId: unitModel.modelId,
    async doGenerate(options): Promise<Answer> {
      const turn = turns[model.doGenerateCalls.length - 1]
      if (!turn) throw new Error("Unexpected model call")
      return typeof turn === "function" ? turn(options) : turn
    },
  })
  return model
}

/** Never answers; rejects only when the call is aborted, as a provider does. */
export const hanging = (arrived: () => void) => ({ abortSignal }: CallOptions) => new Promise<Answer>((_, reject) => {
  arrived()
  abortSignal!.addEventListener("abort", () => reject(abortSignal!.reason), { once: true })
})

/** Host adapter over `listEvents` or a queue: the test delivers the cancellation. */
export function cancellations() {
  const watching = new Map<string, () => void>()
  return {
    port: { watch: ({ runId, onCancel }: { runId: string; onCancel: () => void }) => { watching.set(runId, onCancel); return () => { watching.delete(runId) } } },
    deliver: (runId: string) => watching.get(runId)?.(),
    watching,
  }
}

export interface ExecuteOptions extends Partial<ScriptumAgentRunOptions> { instance?: number; model?: MockLanguageModelV4 }
export const execute = (w: AgentsWorld, f: Fixture, runId: string, { instance = 0, model, ...options }: ExecuteOptions) => runScriptumAgent({
  scriptum: w.services[instance]!, context: f.worker, runId, cancellation: cancellations().port, resolveModel: { languageModel: () => model! },
  executeExternalTool: async () => ({ status: "ok", bytes: 0 }), ...options,
})

/** Host tool that records its calls and answers a text. */
export function externalTool(reply: (call: ExternalToolCall) => ExternalToolResult | Promise<ExternalToolResult> = () => ok("found")) {
  const calls: ExternalToolCall[] = []
  return { calls, handler: async (call: ExternalToolCall) => { calls.push(call); return reply(call) } }
}
export const ok = (output: string): ExternalToolResult => ({ status: "ok", bytes: Buffer.byteLength(output), output })

/** Tool results that the model received in one call, by ID. */
export function received(options: CallOptions) {
  return options.prompt.flatMap(message => message.role === "tool" ? message.content : [])
    .flatMap(part => part.type === "tool-result" ? [[part.toolCallId, part.output] as const] : [])
}

/** Conversation storage of a host with real fencing: one atomic comparison of epochs per operation. */
export function hostMemory() {
  const runs = new Map<string, { fence: number; entries: Map<number, unknown> }>()
  const log: string[] = []
  let beforeSave: ((input: { stepIndex: number }) => void | Promise<void>) | undefined
  const run = (runId: string) => runs.get(runId) ?? runs.set(runId, { fence: 0, entries: new Map() }).get(runId)!
  const enter = (runId: string, epoch: number) => {
    const state = run(runId)
    if (epoch < state.fence) throw new Error("fenced")
    return state
  }
  const port: RunMemoryPort = {
    async fence({ runId, memoryEpoch }) { log.push(`fence:${memoryEpoch}`); enter(runId, memoryEpoch).fence = memoryEpoch },
    async load({ runId, stepIndex, memoryEpoch }) { log.push(`load:${stepIndex}`); return enter(runId, memoryEpoch).entries.get(stepIndex) ?? null },
    async save({ runId, stepIndex, messages, memoryEpoch }) {
      log.push(`save:${stepIndex}`)
      await beforeSave?.({ stepIndex })
      enter(runId, memoryEpoch).entries.set(stepIndex, structuredClone(messages))
    },
    async remove({ runId, fenceEpoch }) { log.push(`remove:${fenceEpoch}`); const state = enter(runId, fenceEpoch); state.fence = fenceEpoch; state.entries.clear() },
  }
  return { port, log, entries: (runId: string) => run(runId).entries, holdSave: (hook: typeof beforeSave) => { beforeSave = hook } }
}

/**
 * Puts the timers of the executor under the control of the test, while the database and the SDK keep real time. A wait
 * between calls to the provider takes no time: the clock jumps to its end, and `waits` keeps its length. `onWait` may
 * take the wait over, for example to abort it. `restore` returns the timers and abort listeners that the executor left.
 */
export function controlledTimers(onWait?: (ms: number) => unknown) {
  /** Function of the executor that calls a timer, or null: a pool of the database also sets timers under an executor call. */
  const caller = () => {
    const frame = (new Error().stack ?? "").split("\n").slice(1).find(line => !/support[\\/]executor\.ts|[\\/](@?vitest|tinyspy)[\\/@]/.test(line))
    return frame && /[\\/]src[\\/]ai[\\/]/.test(frame) ? frame.trim() : null
  }
  const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout, now: performance.now.bind(performance) }
  const pending = new Map<object, { at: number; run: () => void; from: string }>()
  const listeners: { signal: AbortSignal; listener: unknown; from: string }[] = []
  const { addEventListener, removeEventListener } = EventTarget.prototype
  const waits: number[] = []
  let skipped = 0
  const now = () => real.now() + skipped
  const advance = (ms: number) => {
    skipped += ms
    for (;;) {
      const [next] = [...pending].filter(([, timer]) => timer.at <= now()).sort(([, a], [, b]) => a.at - b.at)
      if (!next) return
      pending.delete(next[0])
      next[1].run()
    }
  }
  const spies = [
    vi.spyOn(performance, "now").mockImplementation(now),
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
      const from = caller()
      if (!from) return real.set(run, ms, ...args)
      const handle = {}
      pending.set(handle, { at: now() + ms, run: () => run(...args), from: `${ms} ms ${from}` })
      if (from.includes("Attempt.pause")) {
        waits.push(ms)
        setImmediate(() => { if (onWait) onWait(ms); else advance(ms) })
      }
      return handle
    }) as unknown as typeof setTimeout),
    vi.spyOn(globalThis, "clearTimeout").mockImplementation(handle => {
      if (!pending.delete(handle as unknown as object)) real.clear(handle)
    }),
    vi.spyOn(EventTarget.prototype, "addEventListener").mockImplementation(function (this: EventTarget, ...args) {
      const from = this instanceof AbortSignal ? caller() : null
      if (from) listeners.push({ signal: this as AbortSignal, listener: args[1], from: `listener ${from}` })
      addEventListener.apply(this, args)
    }),
    vi.spyOn(EventTarget.prototype, "removeEventListener").mockImplementation(function (this: EventTarget, ...args) {
      const index = listeners.findIndex(({ signal, listener }) => signal === this && listener === args[1])
      if (index >= 0) listeners.splice(index, 1)
      removeEventListener.apply(this, args)
    }),
  ]
  // An abort already released the listeners that wait for it once.
  const open = () => [...pending.values(), ...listeners.filter(({ signal }) => !signal.aborted)].map(({ from }) => from)
  return {
    waits, advance,
    /** Ends the control and returns what the executor left open, once a lease renewal that was in flight has answered. */
    async restore() {
      try { await vi.waitFor(() => { if (open().length > 0) throw new Error("open") }, { timeout: 2_000, interval: 5 }) } catch { /* what stays open is returned */ }
      for (const spy of spies) spy.mockRestore()
      return open()
    },
  }
}
