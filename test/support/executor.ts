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
