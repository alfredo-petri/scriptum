import { afterAll, beforeAll, expect, it, vi } from "vitest"
import { APICallError, registerTelemetry } from "ai"
import { AgentsCapabilityError, type Scriptum } from "../src/index.ts"
import { runScriptumAgent, type LanguageModelResolver } from "../src/ai/index.ts"
import {
  budget, createAgentsWorld, delegator, events, expectEnded, fixture, inStore, refusal, revokeExecution, runRow, terminalEvents, unitModel,
  type AgentsWorld, type Fixture, type Service,
} from "./support/agents.ts"
import { answer, ask, cancellations, controlledTimers, execute, externalTool, hanging, ok, received, say, scripted } from "./support/executor.ts"
import { content, unwrap } from "./support/world.ts"

let w: AgentsWorld
let one: Service
let two: Service
beforeAll(async () => { w = await createAgentsWorld(); [one, two] = w.services as [Service, Service] })
afterAll(async () => {
  expect(w.world.lockViolations).toEqual([])
  await w?.close()
})

const calls = (f: Fixture, runId: string) => inStore(w, async tx => (await tx.listRunToolCalls(f.org.id, runId)).map(({ toolCallId, tool, situation, status, bytes }) => ({ toolCallId, tool, situation, status, bytes })))
const stepsOf = (agents: AgentsWorld, f: Fixture, runId: string) => inStore(agents, tx => tx.listRunSteps(f.org.id, runId))
const steps = (f: Fixture, runId: string) => stepsOf(w, f, runId)
const approvalOf = async (f: Fixture, runId: string) => unwrap(await one.getRun(f.editor, { runId })).approvals.find(item => item.state === "pending")!
const decide = async (f: Fixture, runId: string, decision: "approved" | "denied") => unwrap(await one.decideApproval(f.editor, { approvalId: (await approvalOf(f, runId)).approvalId, decision }))
const read = (toolCallId = "read") => [toolCallId, "read_task_variant", { language: "pt-BR" }] as [string, string, unknown]
/** Alias of a frozen ID: a readable prefix and eight hexadecimal digits. */
const alias = (model: ReturnType<typeof scripted>, prefix: string) => model.doGenerateCalls[0]!.tools!.map(tool => tool.name).find(name => name.startsWith(prefix))!

it("G10: reads, proposes and finishes, with one reservation and one settlement per model call", async () => {
  const f = await fixture(w, { instructions: "Be brief", limits: { maxOutputTokens: 1_000 } })
  const runId = await f.start({ task: { input: { brief: "shorter title" } } })
  const model = scripted(ask(read()), ask(["propose", "propose_revision", { content: content("Curto", "curto") }]), say())
  w.world.telemetry.length = 0
  const result = await execute(w, f, runId, { model })
  expect(result).toEqual({ outcome: "succeeded", endReason: "completed", steps: 3, usage: { inputTokens: 300, outputTokens: 150, costMicros: 600, durationMs: expect.any(Number) } })
  await expectEnded(w, f.org.id, runId, "succeeded", "completed")
  expect(await steps(f, runId)).toMatchObject([0, 1, 2].map(stepIndex => ({ stepIndex, attempt: 1, costMicros: 200, grantedMaxOutputTokens: 1_000 })))
  expect(await budget(w, f.org.id)).toEqual({ settled: 600, reserved: 0 })

  const [first, second, third] = model.doGenerateCalls
  expect(first!.maxOutputTokens).toBe(1_000)
  expect(first!.prompt[0]).toEqual({ role: "system", content: "Be brief" })
  expect(JSON.stringify(first!.prompt[1])).toContain("shorter title")
  expect(received(second!)).toMatchObject([["read", { type: "json", value: { language: "pt-BR", current: { revisionId: f.p1 }, published: { revisionId: f.p1 } } }]])
  const [{ id }] = await w.world.db.fresh<{ id: string }>("SELECT id FROM scriptum_proposals WHERE run_id = $1", [runId]) as [{ id: string }]
  expect(received(third!)[1]).toEqual(["propose", { type: "json", value: { proposalId: id, state: "pending", created: true } }])
  expect(unwrap(await one.getProposal(f.editor, { proposalId: id }))).toMatchObject({ kind: "revision", state: "pending", result: { title: "Curto" } })
  expect(unwrap(await one.getVariant(f.editor, { postId: f.postId, language: "pt-BR" }))).toMatchObject({ revisionId: f.p1, publishedRevisionId: f.p1 })

  // One event per command; the step is the settlement, with its usage and the frozen model.
  const base = ["agent", "command", "durationMs", "outcome", "packageVersion", "policyAttempts"]
  for (const event of w.world.telemetry.filter(event => event.agent)) {
    expect(Object.keys(event).sort()).toEqual(event.command === "settleStep" ? [...base, "usage"].sort() : base)
    expect(event.agent).toEqual({ provider: unitModel.provider, modelId: unitModel.modelId })
  }
  expect(w.world.telemetry.filter(event => event.command === "settleStep")).toHaveLength(3)
})

it("G10: parallel calls are decided one by one; approved ones run once in the next attempt, in another instance, before the model", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const tool = externalTool(({ tool }) => ok(tool === "host:lookup" ? "a glossary entry" : "sent"))
  const model = scripted(options => {
    const [send, lookup] = ["mcp_crm_send", "host_lookup"].map(prefix => options.tools!.find(tool => tool.name.startsWith(prefix))!.name) as [string, string]
    return ask(read(), ["look", lookup, { term: "fila" }], ["send-1", send, { note: "one" }], ["send-2", send, { note: "two" }])
  })
  expect(await execute(w, f, runId, { model, executeExternalTool: tool.handler })).toMatchObject({ outcome: "awaiting_approval", steps: 1 })
  expect(model.doGenerateCalls).toHaveLength(1)
  expect(tool.calls).toMatchObject([{ tool: "host:lookup", args: { term: "fila" }, idempotencyKey: `${runId}:look`, organizationId: f.org.id }])
  expect(await runRow(w, f.org.id, runId)).toMatchObject({ state: "awaiting_approval" })
  // Nobody can continue while one decision is missing.
  expect(await execute(w, f, runId, { model: scripted() })).toEqual({ outcome: "awaiting_approval", steps: 0 })
  await decide(f, runId, "approved")
  expect(await execute(w, f, runId, { model: scripted() })).toEqual({ outcome: "awaiting_approval", steps: 0 })
  await decide(f, runId, "denied")

  // Another process, and a model that takes another path.
  const next = scripted(say("I give up"))
  const order: string[] = []
  const second = externalTool(() => { order.push("tool"); return ok("sent") })
  next.doGenerate = (original => async options => { order.push("model"); return original(options) })(next.doGenerate)
  expect(await execute(w, f, runId, { instance: 1, model: next, executeExternalTool: second.handler })).toMatchObject({ outcome: "succeeded", steps: 1 })
  expect(order).toEqual(["tool", "model"])
  const [approved] = second.calls
  expect(second.calls).toHaveLength(1)
  expect((await calls(f, runId)).map(call => [call.toolCallId, call.situation, call.status])).toEqual([
    ["look", "executed", "ok"], ["read", "executed", null], ...(approved!.toolCallId === "send-1" ? [["send-1", "executed", "ok"], ["send-2", "denied", null]] : [["send-1", "denied", null], ["send-2", "executed", "ok"]]),
  ])
  // Without memory the approved call comes back with its result, and the rest as outcomes.
  expect(received(next.doGenerateCalls[0]!)).toEqual([[approved!.toolCallId, { type: "text", value: "sent" }]])
  const briefing = JSON.stringify(next.doGenerateCalls[0]!.prompt)
  expect(briefing).toContain("denied")
  expect(briefing).not.toContain("a glossary entry")
  expect(await steps(f, runId)).toMatchObject([{ stepIndex: 0, attempt: 1 }, { stepIndex: 1, attempt: 2 }])
  expect(await budget(w, f.org.id)).toEqual({ settled: 400, reserved: 0 })
})

it("G10: invalid calls reach Scriptum, are recorded and counted, and the model reads why; nothing of them is stored", async () => {
  const f = await fixture(w, { limits: { maxToolCalls: 6 } })
  const runId = await f.start()
  const tool = externalTool()
  const bad = (options: Parameters<typeof received>[0]) => {
    const lookup = options.tools!.find(tool => tool.name.startsWith("host_lookup"))!.name
    return ask(["missing", lookup, {}], ["type", lookup, { term: 7 }], ["extra", lookup, { term: "a", secret: "RAW-SECRET" }],
      ["json", lookup, '{"term": "RAW-BROKEN'], ["proto", lookup, '{"__proto__": {"term": "RAW-PROTO"}}'], ["empty", lookup, ""])
  }
  const model = scripted(bad, say())
  expect(await execute(w, f, runId, { model, executeExternalTool: tool.handler })).toMatchObject({ outcome: "succeeded" })
  expect(tool.calls).toEqual([])
  expect((await calls(f, runId)).map(call => call.situation)).toEqual(Array(6).fill("invalid_input"))
  const replies = received(model.doGenerateCalls[1]!)
  expect(replies.map(([id]) => id)).toEqual(["missing", "type", "extra", "json", "proto", "empty"])
  for (const [id, output] of replies) expect(output, id).toMatchObject({ type: "error-json", value: { error: "invalid_input", issues: [{ path: expect.stringMatching(/^args/) }] } })
  const stored = JSON.stringify([await w.world.db.fresh("SELECT * FROM scriptum_run_tool_calls WHERE run_id = $1", [runId]), await events(w, f.org.id), w.world.telemetry])
  expect(stored).not.toContain("RAW-")

  // One more call than the limit ends the run at once, without another model call.
  const g = await fixture(w, { limits: { maxToolCalls: 1 } })
  const limited = await g.start()
  const last = scripted(ask(read("a"), read("b")))
  expect(await execute(w, g, limited, { model: last })).toMatchObject({ outcome: "failed", endReason: "tool_call_limit", steps: 1, usage: { costMicros: 200 } })
  await expectEnded(w, g.org.id, limited, "failed", "tool_call_limit")
  expect(await budget(w, g.org.id)).toEqual({ settled: 200, reserved: 0 })
})

it.each([["unknown", "publish_revision"], ["outside the version", "propose_revision"]])("G10: a tool that does not exist for the run (%s) ends it with tool_error before any call of the answer runs", async (_, name) => {
  const f = await fixture(w, { tools: ["read_task_variant", "host:lookup"] })
  const runId = await f.start()
  const tool = externalTool()
  const model = scripted(options => ask(["look", alias(model, "host_lookup"), { term: "a" }], ["bad", name, {}], ["broken", options.tools![0]!.name, "{"]))
  expect(await execute(w, f, runId, { model, executeExternalTool: tool.handler })).toMatchObject({ outcome: "failed", code: "tool_error", endReason: "worker_failed", steps: 1 })
  expect(tool.calls).toEqual([])
  expect(await calls(f, runId)).toEqual([])
  await expectEnded(w, f.org.id, runId, "failed", "worker_failed")
})

it("G10: finishReason error ends the run in the settlement, once, and finishRun is never called after it", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const finishing = vi.spyOn(one, "finishRun")
  const model = scripted(answer([{ type: "text", text: "half" }], "error", { input: 70, output: 5 }))
  expect(await execute(w, f, runId, { model })).toEqual({
    outcome: "failed", code: "model_error", endReason: "worker_failed", steps: 1, usage: { inputTokens: 70, outputTokens: 5, costMicros: 80, durationMs: expect.any(Number) },
  })
  expect(finishing).not.toHaveBeenCalled()
  finishing.mockRestore()
  expect(await terminalEvents(w, f.org.id, runId)).toEqual([["run.failed", "worker_failed"]])
  expect(await steps(f, runId)).toMatchObject([{ costMicros: 80, finishReason: "error" }])
})

it("G10: losing the lease at settlement stops the loop before the next model call", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const model = scripted(ask(read()), say())
  const settle = one.settleStep
  const expired = vi.spyOn(one, "settleStep").mockImplementationOnce((ctx, input) => {
    w.clock.advance(61_000)
    return settle(ctx, input)
  })
  try {
    expect(await execute(w, f, runId, { model })).toEqual({ outcome: "failed", code: "lease", steps: 0 })
    expect(model.doGenerateCalls).toHaveLength(1)
    expect(await steps(f, runId)).toMatchObject([{ settledAt: null }])
  } finally {
    expired.mockRestore()
  }
})

const overloaded = (retryable = true, headers: Record<string, string> = { "retry-after-ms": "1" }) => new APICallError({
  message: "PROVIDER-SECRET", url: "https://provider.test/v1?key=PROVIDER-SECRET", requestBodyValues: {}, statusCode: retryable ? 529 : 401, responseHeaders: headers, isRetryable: retryable,
})
const failing = (error: unknown) => () => { throw error }

const providerError = (statusCode: number | undefined, headers: Record<string, string> = { "retry-after-ms": "1" }) => new APICallError({
  message: "PROVIDER-SECRET", url: "https://provider.test/v1?key=PROVIDER-SECRET", requestBodyValues: {}, isRetryable: true, responseHeaders: headers,
  ...(statusCode === undefined ? {} : { statusCode }),
})

/** Outages take no real time here: the waits themselves are tested in `g10-executor-states`. */
async function inOutage<T>(work: (waits: number[]) => Promise<T>): Promise<T> {
  const time = controlledTimers()
  try { return await work(time.waits) } finally { expect(await time.restore()).toEqual([]) }
}

it.each([[429], [503], [529]])("G10: a %s error before an answer is repeated inside the same step", async status => {
  const f = await fixture(w)
  const runId = await f.start()
  const model = scripted(failing(providerError(status)), failing(providerError(status)), say())
  expect(await inOutage(() => execute(w, f, runId, { model }))).toMatchObject({ outcome: "succeeded", steps: 1, usage: { inputTokens: 100, outputTokens: 50, costMicros: 200 } })
  expect(model.doGenerateCalls).toHaveLength(3)
  expect(await steps(f, runId)).toMatchObject([{ inputTokens: 100, finishReason: "stop" }])
})

it.each([[408, "request timeout"], [409, "conflict"], [500, "server error"], [502, "bad gateway"], [504, "gateway timeout"], [undefined, "transport or timeout"]])(
  "G10: a retryable %s (%s) before an answer settles the reservation as unknown and opens a new step after a wait",
  async (status, _label) => {
    const f = await fixture(w)
    const runId = await f.start()
    const model = scripted(failing(providerError(status)), say())
    expect(await inOutage(() => execute(w, f, runId, { model }))).toMatchObject({ outcome: "succeeded", endReason: "completed", steps: 2, usage: { inputTokens: 100, outputTokens: 50 } })
    expect(model.doGenerateCalls).toHaveLength(2)
    const [failedStep, answered] = await steps(f, runId)
    expect(failedStep).toMatchObject({ stepIndex: 0, inputTokens: null, outputTokens: null, finishReason: "other", costMicros: failedStep!.reservedMicros })
    expect(answered).toMatchObject({ stepIndex: 1, inputTokens: 100, outputTokens: 50, finishReason: "stop", costMicros: 200 })
    expect(await budget(w, f.org.id)).toEqual({ settled: failedStep!.reservedMicros + 200, reserved: 0 })
  },
)

it("G10: another retryable failure spends one of maxSteps when the next step is reserved", async () => {
  const f = await fixture(w, { limits: { maxSteps: 1 } })
  const runId = await f.start()
  const model = scripted(failing(providerError(500)), say())
  expect(await execute(w, f, runId, { model })).toMatchObject({ outcome: "failed", endReason: "step_limit", steps: 1 })
  expect(model.doGenerateCalls).toHaveLength(1)
  await expectEnded(w, f.org.id, runId, "failed", "step_limit")
})

it.each([[{ "retry-after-ms": "1250" }, 1_250], [{ "retry-after": "2" }, 2_000], ["http-date", 5_000]] as const)(
  "G10: retry-after accepts %s as milliseconds, seconds or an HTTP date",
  async (header, expectedDelay) => {
    const f = await fixture(w)
    const runId = await f.start()
    const headers = header === "http-date" ? { "retry-after": new Date(w.clock.current + expectedDelay).toUTCString() } : header
    const model = scripted(failing(providerError(429, headers)), say())
    await inOutage(async waits => {
      expect(await execute(w, f, runId, { model })).toMatchObject({ outcome: "succeeded", steps: 1 })
      expect(waits).toEqual([expectedDelay])
    })
    expect(model.doGenerateCalls).toHaveLength(2)
  },
)

it.each([["seconds", { "retry-after": "120" }], ["date", { "retry-after": "Mon, 11 May 2026 12:00:00 GMT" }], ["milliseconds", { "retry-after-ms": "120000" }]])(
  "G10: retry-after above 60 s as %s stops the attempt instead of being ignored",
  async (_, headers) => {
    const f = await fixture(w)
    const model = scripted(failing(providerError(429, headers)), say())
    expect(await execute(w, f, await f.start(), { model })).toMatchObject({ outcome: "failed", code: "retry_later", retryAt: expect.any(Date), steps: 1, usage: { costMicros: 0 } })
    expect(model.doGenerateCalls).toHaveLength(1)
  },
)

it.each([["a refusal that never goes away", true, 3], ["a permanent error", false, 1]])("G10: %s gives up once and leaks nothing", async (_, retryable, expected) => {
  const f = await fixture(w)
  const runId = await f.start()
  w.world.telemetry.length = 0
  const model = scripted(...Array(3).fill(failing(overloaded(retryable))))
  const result = await inOutage(() => execute(w, f, runId, { model }))
  expect(result).toMatchObject({ outcome: "failed", code: "model_error", endReason: "worker_failed", steps: 1 })
  expect(model.doGenerateCalls).toHaveLength(expected)
  const [step] = await steps(f, runId)
  expect(step).toMatchObject(retryable ? { inputTokens: 0, costMicros: 0 } : { inputTokens: null, costMicros: step!.reservedMicros })
  await expectEnded(w, f.org.id, runId, "failed", "worker_failed")
  expect(JSON.stringify([result, w.world.telemetry, await events(w, f.org.id)])).not.toContain("PROVIDER-SECRET")
})

it.each([["length", "invalid_output"], ["content-filter", "invalid_output"], ["other", "invalid_output"]] as const)("G10: an answer without a call that ended by %s fails the run as %s", async (finish, code) => {
  const f = await fixture(w)
  const runId = await f.start()
  expect(await execute(w, f, runId, { model: scripted(say("cut", finish)) })).toMatchObject({ outcome: "failed", code, endReason: "worker_failed", steps: 1 })
  await expectEnded(w, f.org.id, runId, "failed", "worker_failed")
})

it("G10: unknown usage charges the reservation; usage above it ends the run as budget_exhausted without another call", async () => {
  const f = await fixture(w)
  const unknown = await f.start()
  await execute(w, f, unknown, { model: scripted(answer([{ type: "text", text: "x" }], "stop", { input: undefined, output: 5 })) })
  const [step] = await steps(f, unknown)
  expect(step).toMatchObject({ inputTokens: null, outputTokens: null, costMicros: step!.reservedMicros })
  const over = await f.start()
  const model = scripted({ ...ask(read()), usage: answer([], "stop", { input: 500_000, output: 10 }).usage })
  expect(await execute(w, f, over, { model })).toMatchObject({ outcome: "failed", endReason: "budget_exhausted", usage: { costMicros: 500_020 } })
  expect(model.doGenerateCalls).toHaveLength(1)
  await expectEnded(w, f.org.id, over, "failed", "budget_exhausted")
})

it("round 1 blocking: real usage above maxTokensPerStep is kept in full up to the absolute ceiling and ends the run", async () => {
  const narrow = await createAgentsWorld({ instances: 1, limits: { maxTokensPerStep: 20_000 } })
  try {
    const f = await fixture(narrow)
    const over = await f.start()
    const model = scripted({ ...ask(read()), usage: answer([], "stop", { input: 80_000, output: 10 }).usage })
    narrow.world.telemetry.length = 0
    expect(await execute(narrow, f, over, { model })).toMatchObject({
      outcome: "failed", endReason: "budget_exhausted", steps: 1,
      usage: { inputTokens: 80_000, outputTokens: 10, costMicros: 80_020 },
    })
    expect(model.doGenerateCalls).toHaveLength(1)
    expect(await stepsOf(narrow, f, over)).toMatchObject([{ stepIndex: 0, inputTokens: 80_000, outputTokens: 10, costMicros: 80_020 }])
    expect(narrow.world.telemetry.filter(event => event.command === "settleStep")).toMatchObject([
      { usage: { inputTokens: 80_000, outputTokens: 10, costMicros: 80_020, durationMs: expect.any(Number) } },
    ])
    expect(await budget(narrow, f.org.id)).toEqual({ settled: 80_020, reserved: 0 })
    const ledger = await narrow.world.db.fresh<{ amount_micros: string }>("SELECT amount_micros::text FROM scriptum_budget_ledger WHERE organization_id = $1 AND kind = 'settle' ORDER BY agent_id NULLS LAST", [f.org.id])
    expect(ledger.map(row => row.amount_micros)).toEqual(["80020", "80020"])
    await expectEnded(narrow, f.org.id, over, "failed", "budget_exhausted")
  } finally { await narrow.close() }
})

it("round 1 blocking: a step input estimate above the ceiling ends the run with a typed result and no model call", async () => {
  const narrow = await createAgentsWorld({ instances: 1, limits: { maxTokensPerStep: 20_000 } })
  try {
    const f = await fixture(narrow, { instructions: "x".repeat(50_000) })
    const runId = await f.start()
    const model = scripted(say())
    expect(await execute(narrow, f, runId, { model })).toEqual({ outcome: "failed", code: "model_error", endReason: "worker_failed", steps: 0 })
    expect(model.doGenerateCalls).toEqual([])
    expect(await stepsOf(narrow, f, runId)).toEqual([])
    expect(await narrow.world.db.fresh("SELECT count(*)::int AS n FROM scriptum_budget_ledger WHERE organization_id = $1 AND kind = 'reserve'", [f.org.id])).toEqual([{ n: 0 }])
    await expectEnded(narrow, f.org.id, runId, "failed", "worker_failed")
  } finally { await narrow.close() }
})

it("round 1 blocking: usage exactly at the per-step ceiling follows the normal path", async () => {
  const narrow = await createAgentsWorld({ instances: 1, limits: { maxTokensPerStep: 20_000, maxOutputTokens: 20_000 } })
  narrow.models.set("quality", { ...unitModel, maxOutputTokens: 20_000 })
  try {
    const f = await fixture(narrow)
    const runId = await f.start()
    const model = scripted(answer([{ type: "text", text: "Done" }], "stop", { input: 20_000, output: 0 }))
    expect(await execute(narrow, f, runId, { model })).toMatchObject({
      outcome: "succeeded", endReason: "completed", steps: 1,
      usage: { inputTokens: 20_000, outputTokens: 0, costMicros: 20_000 },
    })
    expect(await stepsOf(narrow, f, runId)).toMatchObject([{ inputTokens: 20_000, outputTokens: 0, costMicros: 20_000 }])
    expect(await budget(narrow, f.org.id)).toEqual({ settled: 20_000, reserved: 0 })
  } finally { await narrow.close() }
})

it("round 1 blocking: a 256-token ceiling accepts the real 800-token usage instead of truncating it", async () => {
  const narrow = await createAgentsWorld({ instances: 1, limits: { maxTokensPerStep: 256, maxOutputTokens: 256 } })
  narrow.models.set("quality", { ...unitModel, maxOutputTokens: 256 })
  try {
    const f = await fixture(narrow, { tools: [], instructions: "" })
    const runId = await f.start()
    const model = scripted(answer([{ type: "text", text: "Done" }], "stop", { input: 800, output: 10 }))
    expect(await execute(narrow, f, runId, { model })).toMatchObject({
      outcome: "failed", endReason: "budget_exhausted", steps: 1,
      usage: { inputTokens: 800, outputTokens: 10, costMicros: 820 },
    })
    expect(await stepsOf(narrow, f, runId)).toMatchObject([{ inputTokens: 800, outputTokens: 10, costMicros: 820 }])
    expect(await budget(narrow, f.org.id)).toEqual({ settled: 820, reserved: 0 })
  } finally { await narrow.close() }
})

it("round 1 blocking: a reported token above the absolute ceiling is unknown usage, never a truncated real value", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const model = scripted({ ...say("Done"), usage: answer([], "stop", { input: 1_000_000_001, output: 10 }).usage })
  const result = await execute(w, f, runId, { model })
  const [step] = await steps(f, runId)
  expect(step).toMatchObject({ inputTokens: null, outputTokens: null, finishReason: "error", costMicros: step!.reservedMicros })
  expect(result).toMatchObject({ outcome: "failed", code: "model_error", endReason: "worker_failed", steps: 1, usage: { inputTokens: 0, outputTokens: 0, costMicros: step!.reservedMicros } })
  await expectEnded(w, f.org.id, runId, "failed", "worker_failed")
  expect(JSON.stringify([result, await steps(f, runId), w.world.telemetry])).not.toContain("1000000001")
})

it("round 1 blocking: usage above the absolute ceiling ends the run before any tool of the answer runs", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const model = scripted({ ...ask(read("first")), usage: answer([], "stop", { input: 1_000_000_001, output: 10 }).usage })
  expect(await execute(w, f, runId, { model })).toMatchObject({ outcome: "failed", code: "model_error", endReason: "worker_failed", steps: 1 })
  expect(model.doGenerateCalls).toHaveLength(1)
  expect(await calls(f, runId)).toEqual([])
  await expectEnded(w, f.org.id, runId, "failed", "worker_failed")
})

it("round 1 blocking: usage above the configured ceiling ends the run as budget_exhausted even when the reservation would cover it", async () => {
  const narrow = await createAgentsWorld({ instances: 1, limits: { maxTokensPerStep: 20_000 } })
  try {
    const f = await fixture(narrow)
    const runId = await f.start()
    const claimed = await f.claim(runId)
    const reserved = unwrap(await narrow.services[0]!.reserveStep(f.worker, { runId, leaseToken: claimed.leaseToken, stepIndex: 0, estimatedInputTokens: 20_000 }))
    expect(reserved.reservedMicros).toBeGreaterThan(20_001)
    const settled = unwrap(await narrow.services[0]!.settleStep(f.worker, { runId, leaseToken: claimed.leaseToken, stepIndex: 0, usage: { inputTokens: 20_001, outputTokens: 0 }, durationMs: 1, finishReason: "stop" }))
    expect(settled).toMatchObject({ costMicros: 20_001, run: { state: "failed", endReason: "budget_exhausted" } })
    expect(await budget(narrow, f.org.id)).toEqual({ settled: 20_001, reserved: 0 })
    await expectEnded(narrow, f.org.id, runId, "failed", "budget_exhausted")
  } finally { await narrow.close() }
})

it("round 1 blocking: settleStep records usage above the configured ceiling up to 1e9 and refuses above it", async () => {
  const narrow = await createAgentsWorld({ instances: 1, limits: { maxTokensPerStep: 256, maxOutputTokens: 256 } })
  narrow.models.set("quality", { ...unitModel, maxOutputTokens: 256 })
  try {
    const f = await fixture(narrow)
    const run = await f.open()
    const settled = unwrap(await narrow.services[0]!.settleStep(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, usage: { inputTokens: 800, outputTokens: 0 }, durationMs: 1, finishReason: "stop" }))
    expect(settled).toMatchObject({ costMicros: 800, run: { state: "failed", endReason: "budget_exhausted" } })
    expect(await inStore(narrow, tx => tx.listRunSteps(f.org.id, run.runId))).toMatchObject([{ inputTokens: 800, costMicros: 800 }])
    const other = await f.open()
    expect(refusal(await narrow.services[0]!.settleStep(f.worker, { runId: other.runId, leaseToken: other.leaseToken, stepIndex: 0, usage: { inputTokens: 1_000_000_001, outputTokens: 0 }, durationMs: 1, finishReason: "stop" }))).toBe("invalid_input")
  } finally { await narrow.close() }
})

it("G10: maxSteps, a spent budget and a missing budget stop before the model", async () => {
  const f = await fixture(w, { limits: { maxSteps: 2 } })
  const runId = await f.start()
  const model = scripted(ask(read("a")), ask(read("b")))
  expect(await execute(w, f, runId, { model })).toMatchObject({ outcome: "failed", endReason: "step_limit", steps: 2 })
  await expectEnded(w, f.org.id, runId, "failed", "step_limit")

  const poor = await f.start({ limits: { maxCostMicros: 600 } })
  expect(await execute(w, f, poor, { model: scripted() })).toMatchObject({ outcome: "failed", endReason: "budget_exhausted", steps: 0 })
  await expectEnded(w, f.org.id, poor, "failed", "budget_exhausted")

  const waiting = await f.start()
  unwrap(await one.setBudget(f.editor, { limitMicros: null, expectedLimitMicros: 100_000_000 }))
  expect(await execute(w, f, waiting, { model: scripted() })).toEqual({ outcome: "failed", code: "budget_unconfigured", steps: 0 })
  expect(await runRow(w, f.org.id, waiting)).toMatchObject({ state: "running", endReason: null })
})

it("G10: the grant of the budget is the ceiling given to the model", async () => {
  const f = await fixture(w)
  const runId = await f.start({ limits: { maxCostMicros: 6_000 } })
  const model = scripted(say())
  await execute(w, f, runId, { model })
  const [step] = await steps(f, runId)
  expect(step!.grantedMaxOutputTokens).toBeLessThan(3_000)
  expect(model.doGenerateCalls[0]!.maxOutputTokens).toBe(step!.grantedMaxOutputTokens)
})

it.each([
  ["another provider", () => ({ ...scripted(), provider: "other" })], ["another model", () => ({ ...scripted(), modelId: "other" })], ["a gateway name", () => "acme/writer-1"],
  ["nothing", () => undefined], ["an error", () => { throw new Error("RESOLVER-SECRET") }],
])("G10: a resolver that returns %s ends the run before a reservation, without a fallback", async (_, resolve) => {
  const f = await fixture(w)
  const runId = await f.start()
  const languageModel = vi.fn(resolve as LanguageModelResolver["languageModel"])
  expect(await execute(w, f, runId, { resolveModel: { languageModel } })).toEqual({ outcome: "failed", code: "model_error", endReason: "worker_failed", steps: 0 })
  expect(languageModel.mock.calls).toEqual([[unitModel]])
  expect(await steps(f, runId)).toEqual([])
  await expectEnded(w, f.org.id, runId, "failed", "worker_failed")
})

it("G10: the model is resolved once, from the frozen description and not from the registry", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  w.models.set("quality", { ...unitModel, modelId: "writer-2" })
  const model = scripted(ask(read()), say())
  const languageModel = vi.fn(() => model)
  expect(await execute(w, f, runId, { resolveModel: { languageModel } })).toMatchObject({ outcome: "succeeded" })
  w.models.set("quality", unitModel)
  expect(languageModel.mock.calls).toEqual([[unitModel]])
})

it("G10: a cancellation confirmed by another connection aborts the model call; the step is left to the reaper", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const arrived = Promise.withResolvers<void>()
  const host = cancellations()
  const model = scripted(hanging(arrived.resolve))
  const running = execute(w, f, runId, { model, cancellation: host.port })
  await arrived.promise
  unwrap(await two.cancelRun(f.editor, { runId }))
  host.deliver(runId)
  expect(await running).toEqual({ outcome: "cancelled", endReason: "cancelled", steps: 0 })
  expect(model.doGenerateCalls).toHaveLength(1)
  expect(await steps(f, runId)).toMatchObject([{ settledAt: null }])
  expect(host.watching.size).toBe(0)
  await expectEnded(w, f.org.id, runId, "cancelled", "cancelled")
  w.clock.advance(61_000)
  unwrap(await one.reapRuns({}))
  const [step] = await steps(f, runId)
  expect(step).toMatchObject({ costMicros: step!.reservedMicros })
})

it("G10: a cancellation while a tool works still records the usage that the model reported", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const host = cancellations()
  const tool = externalTool(async () => {
    unwrap(await two.cancelRun(f.editor, { runId }))
    host.deliver(runId)
    return ok("late")
  })
  const model = scripted(() => ask(["look", alias(model, "host_lookup"), { term: "a" }]))
  expect(await execute(w, f, runId, { model, cancellation: host.port, executeExternalTool: tool.handler })).toMatchObject({ outcome: "cancelled", endReason: "cancelled", steps: 1, usage: { costMicros: 200 } })
  expect(await calls(f, runId)).toMatchObject([{ situation: "allowed", status: null }])
  expect(await budget(w, f.org.id)).toEqual({ settled: 200, reserved: 0 })
  await expectEnded(w, f.org.id, runId, "cancelled", "cancelled")
})

it("G10: stopping the worker does not end the run; the next one continues it", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const arrived = Promise.withResolvers<void>()
  const shutdown = new AbortController()
  const running = execute(w, f, runId, { model: scripted(hanging(arrived.resolve)), signal: shutdown.signal })
  await arrived.promise
  shutdown.abort()
  expect(await running).toEqual({ outcome: "cancelled", steps: 0 })
  expect(await runRow(w, f.org.id, runId)).toMatchObject({ state: "running", endReason: null })
  expect(await execute(w, f, runId, { model: scripted(), signal: AbortSignal.abort() })).toEqual({ outcome: "cancelled", steps: 0 })
  expect((await runRow(w, f.org.id, runId)).currentAttempt).toBe(1)
  w.clock.advance(61_000)
  expect(await execute(w, f, runId, { model: scripted(say()) })).toMatchObject({ outcome: "succeeded", steps: 1 })
  expect(await steps(f, runId)).toMatchObject([{ stepIndex: 0, attempt: 1 }, { stepIndex: 1, attempt: 2 }])
})

it("round 1 item 6: a timeout above 2_147_483_647 ms does not fire a false deadline when the timer clamps", async () => {
  const long = await createAgentsWorld({ instances: 1, limits: { timeoutMs: 31_536_000_000, maxRunAgeMs: 31_536_000_000 } })
  try {
    const f = await fixture(long)
    const runId = await f.start()
    const arrived = Promise.withResolvers<void>()
    const shutdown = new AbortController()
    const model = scripted(hanging(arrived.resolve))
    const timers = vi.spyOn(globalThis, "setTimeout")
    let handle: NodeJS.Timeout | undefined
    try {
      const running = execute(long, f, runId, { model, signal: shutdown.signal })
      await arrived.promise
      const index = timers.mock.calls.findLastIndex(([, ms]) => ms === 2_147_483_647)
      const scheduled = timers.mock.results[index]
      expect(scheduled?.type).toBe("return")
      handle = scheduled!.value as NodeJS.Timeout
      const callback = timers.mock.calls[index]![0] as () => void
      callback()
      const early = await Promise.race([running, new Promise(resolve => setTimeout(resolve, 100, "still-running"))])
      expect(early).toBe("still-running")
      clearTimeout(handle)
      shutdown.abort()
      expect(await running).toEqual({ outcome: "cancelled", steps: 0 })
      expect(model.doGenerateCalls).toHaveLength(1)
    } finally {
      if (handle) clearTimeout(handle)
      shutdown.abort()
      timers.mockRestore()
    }
  } finally { await long.close() }
})

it("G10: running out of active time aborts the model and ends the run by deadline", async () => {
  const f = await fixture(w, { limits: { timeoutMs: 1_000 } })
  const runId = await f.start()
  const time = controlledTimers()
  const model = scripted(hanging(() => { w.clock.advance(1_000); time.advance(1_000) }))
  try { expect(await execute(w, f, runId, { model })).toMatchObject({ outcome: "failed", endReason: "deadline", steps: 1 }) } finally { expect(await time.restore()).toEqual([]) }
  await expectEnded(w, f.org.id, runId, "failed", "deadline")
})

it.each(["revocation", "lost lease", "cancellation without a notice"] as const)("G10: the renewal of the lease finds a %s in the middle of a model call and aborts it", async cause => {
  const f = await fixture(w)
  const runId = await f.start()
  const arrived = Promise.withResolvers<void>()
  const model = scripted(hanging(arrived.resolve))
  const time = controlledTimers()
  const running = execute(w, f, runId, { model })
  await arrived.promise
  if (cause === "revocation") await revokeExecution(w, f.org, delegator(f.org))
  if (cause === "cancellation without a notice") unwrap(await two.cancelRun(f.editor, { runId }))
  if (cause === "lost lease") {
    w.clock.advance(61_000)
    await f.claim(runId, { instance: 1 })
  }
  time.advance(2_000)
  const result = await running
  expect(await time.restore()).toEqual([])
  expect(model.doGenerateCalls).toHaveLength(1)
  if (cause === "revocation") {
    expect(result).toEqual({ outcome: "failed", endReason: "revoked", steps: 0 })
    await expectEnded(w, f.org.id, runId, "failed", "revoked")
  } else if (cause === "lost lease") {
    expect(result).toEqual({ outcome: "failed", code: "lease", steps: 0 })
    expect(await runRow(w, f.org.id, runId)).toMatchObject({ state: "running", currentAttempt: 2 })
  } else expect(result).toEqual({ outcome: "cancelled", endReason: "cancelled", steps: 0 })
})

/** Holds the request of the call `send` until `gate`, and tells how it was answered and how results were recorded. */
function watchedCalls(gate: Promise<unknown>) {
  const sent = Promise.withResolvers<string>()
  const recorded = Promise.withResolvers<void>()
  const results: string[] = []
  const [calling, recording] = [one.callRunTool, one.recordToolResult]
  const spies = [
    vi.spyOn(one, "callRunTool").mockImplementation(async (ctx, input) => {
      if (input.toolCallId !== "send") return calling(ctx, input)
      await gate
      const result = await calling(ctx, input)
      sent.resolve(result.ok ? result.value.kind : refusal(result))
      return result
    }),
    vi.spyOn(one, "recordToolResult").mockImplementation(async (ctx, input) => {
      const result = await recording(ctx, input)
      results.push(result.ok ? `ok:${result.value.run.endReason}` : refusal(result))
      recorded.resolve()
      return result
    }),
  ]
  return { sent: sent.promise, recorded: recorded.promise, results, restore: () => { for (const spy of spies) spy.mockRestore() } }
}

it("G10: an effect in flight when the delegator is revoked is recorded, and the run ends as revoked", async () => {
  // The parallel call asks after the revocation and before the result, after both, or before both: one history.
  for (const order of ["call first", "result first", "call before the revocation"] as const) {
    const f = await fixture(w)
    const runId = await f.start()
    const revoked = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const seen = watchedCalls(gate.promise)
    const model = scripted(() => ask(["look", alias(model, "host_lookup"), { term: "a" }], ["send", alias(model, "mcp_crm"), { note: "x" }]))
    const tool = externalTool(async () => {
      if (order === "call before the revocation") { gate.resolve(); expect(await seen.sent).toBe("approval_required") }
      await revokeExecution(w, f.org, delegator(f.org))
      revoked.resolve()
      if (order === "call first") { gate.resolve(); expect(await seen.sent).toBe("access_denied:revoked") }
      return ok("effect")
    })
    if (order === "result first") void seen.recorded.then(gate.resolve)
    try {
      expect(await execute(w, f, runId, { model, executeExternalTool: tool.handler }), order).toMatchObject({ outcome: "failed", endReason: "revoked", usage: { costMicros: 200 } })
    } finally { seen.restore() }
    expect(tool.calls).toHaveLength(1)
    expect(seen.results, order).toEqual(["ok:revoked"])
    expect((await calls(f, runId)).find(call => call.toolCallId === "look")).toMatchObject({ situation: "executed", status: "ok", bytes: 6 })
    expect((await calls(f, runId)).find(call => call.toolCallId === "send")?.situation, order).toBe(order === "call before the revocation" ? "cancelled" : undefined)
    await expectEnded(w, f.org.id, runId, "failed", "revoked")
    expect(await budget(w, f.org.id)).toEqual({ settled: 200, reserved: 0 })
  }
})

it.each(["host read", "approved call"] as const)("E8: the renewal of the lease learns of the revocation first, and the %s that the host had finished is recorded", async kind => {
  const f = await fixture(w)
  const runId = await f.start()
  const lookup: ReturnType<typeof scripted> = scripted(() => ask(["effect", alias(lookup, "host_lookup"), { term: "a" }]))
  if (kind === "approved call") {
    const first: ReturnType<typeof scripted> = scripted(() => ask(["effect", alias(first, "mcp_crm"), { note: "one" }]))
    expect(await execute(w, f, runId, { model: first })).toMatchObject({ outcome: "awaiting_approval" })
    await decide(f, runId, "approved")
  }
  const seen = watchedCalls(Promise.resolve())
  const time = controlledTimers()
  const tool = externalTool(async ({ signal }) => {
    await revokeExecution(w, f.org, delegator(f.org))
    const aborted = new Promise<void>(resolve => signal!.addEventListener("abort", () => resolve(), { once: true }))
    time.advance(2_000)
    await aborted
    await expectEnded(w, f.org.id, runId, "failed", "revoked")
    return ok("effect")
  })
  try {
    expect(await execute(w, f, runId, { model: kind === "host read" ? lookup : scripted(), executeExternalTool: tool.handler })).toMatchObject({ outcome: "failed", endReason: "revoked" })
  } finally { await time.restore(); seen.restore() }
  expect(tool.calls).toHaveLength(1)
  expect(seen.results).toEqual(["ok:revoked"])
  expect(await calls(f, runId)).toMatchObject([{ toolCallId: "effect", situation: "executed", status: "ok", bytes: 6 }])
  await expectEnded(w, f.org.id, runId, "failed", "revoked")
})

it("E8: a handler that fails after the signal leaves no result, because nobody knows what it did", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const model: ReturnType<typeof scripted> = scripted(() => ask(["effect", alias(model, "host_lookup"), { term: "a" }]))
  const seen = watchedCalls(Promise.resolve())
  const time = controlledTimers()
  const tool = externalTool(async ({ signal }) => {
    await revokeExecution(w, f.org, delegator(f.org))
    const aborted = new Promise<void>(resolve => signal!.addEventListener("abort", () => resolve(), { once: true }))
    time.advance(2_000)
    await aborted
    throw new Error("cut off")
  })
  try {
    expect(await execute(w, f, runId, { model, executeExternalTool: tool.handler })).toMatchObject({ outcome: "failed", endReason: "revoked" })
  } finally { await time.restore(); seen.restore() }
  expect(seen.results).toEqual([])
  expect(await calls(f, runId)).toMatchObject([{ situation: "allowed", status: null, bytes: null }])
})

it("G10: a terminal recordToolResult during resumption stops before reserving or finishing again", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const first = scripted(() => ask(["send", alias(first, "mcp_crm"), { note: "one" }]))
  expect(await execute(w, f, runId, { model: first })).toMatchObject({ outcome: "awaiting_approval" })
  await decide(f, runId, "approved")
  const tool = externalTool(async () => { await revokeExecution(w, f.org, delegator(f.org)); return ok("sent") })
  const next = scripted(say())
  const reserve = vi.spyOn(one, "reserveStep")
  const finish = vi.spyOn(one, "finishRun")
  try {
    expect(await execute(w, f, runId, { model: next, executeExternalTool: tool.handler })).toEqual({ outcome: "failed", endReason: "revoked", steps: 0 })
    expect(await calls(f, runId)).toMatchObject([{ situation: "executed", status: "ok", bytes: 4 }])
    expect(reserve.mock.calls.length).toBe(0)
    expect(finish.mock.calls.length).toBe(0)
    expect(next.doGenerateCalls).toHaveLength(0)
    await expectEnded(w, f.org.id, runId, "failed", "revoked")
  } finally {
    reserve.mockRestore()
    finish.mockRestore()
  }
})

it("G10: a refused executor or claim is told apart from a run that is over", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const stranger = { ...f.worker, actor: { id: "stranger", kind: "agent" as const } }
  expect(await execute(w, f, runId, { model: scripted(), context: stranger })).toEqual({ outcome: "failed", code: "access_denied", steps: 0 })
  expect(await execute(w, f, runId, { model: scripted(), leaseMs: 9_999 })).toEqual({ outcome: "failed", code: "invalid_input", steps: 0 })
  await f.claim(runId)
  expect(await execute(w, f, runId, { model: scripted() })).toEqual({ outcome: "failed", code: "lease", steps: 0 })
  unwrap(await one.cancelRun(f.editor, { runId }))
  expect(await execute(w, f, runId, { model: scripted() })).toEqual({ outcome: "cancelled", endReason: "cancelled", steps: 0 })
})

const lookupTool = {
  toolId: "host:lookup", source: "host", effect: "read", description: "Look up a glossary term", authoring: false,
  inputSchema: { type: "object", properties: { term: { type: "string", maxLength: 40 }, limit: { type: "integer", minimum: 1 } }, required: ["term"] },
} as const

async function worldWithPendingDescribe(limits: Record<string, number> = {}) {
  const pending = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const state = { hangOn: 0, calls: 0 }
  const agents = await createAgentsWorld({
    instances: 1, limits,
    agents: {
      tools: { describe: async ({ toolId }: { toolId: string }) => {
        if (toolId !== "host:lookup") return null
        state.calls += 1
        if (state.hangOn > 0 && state.calls === state.hangOn) { entered.resolve(); await pending.promise }
        return lookupTool
      } },
    },
  })
  return { agents, pending, entered: entered.promise, state }
}

it("round 1 item 5: a pending tools.describe is aborted by the worker signal without a reservation and releases the watch", async () => {
  const { agents, pending, entered, state } = await worldWithPendingDescribe()
  try {
    const f = await fixture(agents, { tools: ["read_task_variant", "host:lookup"] })
    const runId = await f.start()
    state.calls = 0
    state.hangOn = 1
    const host = cancellations()
    const shutdown = new AbortController()
    const model = scripted(say())
    const reserve = vi.spyOn(agents.services[0]!, "reserveStep")
    const running = execute(agents, f, runId, { model, cancellation: host.port, signal: shutdown.signal })
    await entered
    expect(host.watching.size).toBe(1)
    shutdown.abort()
    let early: unknown
    try {
      early = await Promise.race([running, new Promise(resolve => setTimeout(resolve, 150, "still-waiting"))])
    } finally { pending.resolve() }
    const result = early === "still-waiting" ? await running : early
    expect(early).toEqual({ outcome: "cancelled", steps: 0 })
    expect(result).toEqual({ outcome: "cancelled", steps: 0 })
    expect(reserve).not.toHaveBeenCalled()
    expect(model.doGenerateCalls).toHaveLength(0)
    expect(await stepsOf(agents, f, runId)).toEqual([])
    expect(host.watching.size).toBe(0)
  } finally {
    pending.resolve()
    await agents.close()
  }
})

it("round 1 item 5: a pending tools.describe is aborted by the deadline without a reservation and releases the watch", async () => {
  const { agents, pending, entered, state } = await worldWithPendingDescribe({ timeoutMs: 1_000 })
  try {
    const f = await fixture(agents, { tools: ["read_task_variant", "host:lookup"] })
    const runId = await f.start()
    state.calls = 0
    state.hangOn = 2
    const host = cancellations()
    const model = scripted(say())
    const reserve = vi.spyOn(agents.services[0]!, "reserveStep")
    const time = controlledTimers()
    const running = execute(agents, f, runId, { model, cancellation: host.port })
    await entered
    expect(host.watching.size).toBe(1)
    let early: unknown
    try {
      time.advance(1_000)
      early = await Promise.race([running, new Promise(resolve => setTimeout(resolve, 500, "still-waiting"))])
    } finally { pending.resolve(); await time.restore() }
    const result = early === "still-waiting" ? await running : early
    expect(early).toMatchObject({ outcome: "failed", steps: 0 })
    expect(result).toEqual(early)
    expect(reserve).not.toHaveBeenCalled()
    expect(model.doGenerateCalls).toHaveLength(0)
    expect(await stepsOf(agents, f, runId)).toEqual([])
    expect(host.watching.size).toBe(0)
  } finally {
    pending.resolve()
    await agents.close()
  }
})

it("G10: only the object returned by createScriptum is accepted, and a defect of the store reaches the host", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const claiming = vi.fn(one.claimRun)
  const base = { context: f.worker, runId, cancellation: cancellations().port, resolveModel: { languageModel: () => scripted() } }
  await expect(runScriptumAgent({ ...base, scriptum: { ...one, claimRun: claiming } })).rejects.toThrow(AgentsCapabilityError)
  expect(claiming).not.toHaveBeenCalled()
  // @ts-expect-error a double that only implements Scriptum has no AgentsRunner
  void (() => runScriptumAgent({ ...base, scriptum: one as Scriptum }))

  w.before.set("insertRunToolCall", () => { throw new TypeError("defect") })
  const model = scripted(ask(read()))
  await expect(execute(w, f, runId, { model })).rejects.toThrow("defect")
  w.before.delete("insertRunToolCall")
  expect(model.doGenerateCalls).toHaveLength(1)
})

it("G10: prompts, answers and warnings never reach the global integrations or the logger of the SDK", async () => {
  const seen: unknown[] = []
  registerTelemetry(new Proxy({}, { get: (_, name) => typeof name === "string" && name.startsWith("on") ? (event: unknown) => { seen.push([name, event]) } : undefined }))
  const logged = [vi.spyOn(console, "warn"), vi.spyOn(console, "info"), vi.spyOn(console, "log")]
  const f = await fixture(w, { instructions: "PRIVATE-INSTRUCTIONS" })
  const runId = await f.start()
  const model = scripted({ ...say("PRIVATE-ANSWER"), warnings: [{ type: "other", message: "PRIVATE-WARNING" }] })
  expect(await execute(w, f, runId, { model })).toMatchObject({ outcome: "succeeded" })
  globalThis.AI_SDK_TELEMETRY_INTEGRATIONS = []
  expect(seen).toEqual([])
  for (const spy of logged) { expect(spy).not.toHaveBeenCalled(); spy.mockRestore() }
})

it("item 6: a call with broken arguments is registered under the stop signal of the worker", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const shutdown = new AbortController()
  const spy = vi.spyOn(one, "callRunTool").mockImplementation(async () => { shutdown.abort(); return { ok: false as const, error: { code: "unavailable" as const, message: "down", retryable: true } } })
  try {
    expect(await execute(w, f, runId, { model: scripted(ask(["broken", "read_task_variant", "{"])), signal: shutdown.signal })).toMatchObject({ outcome: "cancelled", steps: 1, usage: { costMicros: 200 } })
    await new Promise(done => setTimeout(done, 700))
    expect(spy.mock.calls).toMatchObject([[f.worker, { toolCallId: "broken", inputError: true }]])
  } finally { spy.mockRestore() }
})

it("item 6: a model of the v2 specification makes the SDK warn once per attempt, with the provider and the model only", async () => {
  const f = await fixture(w, { instructions: "PRIVATE-INSTRUCTIONS" })
  const runId = await f.start()
  const warned: unknown[] = []
  const turns = [
    { content: [{ type: "tool-call" as const, toolCallId: "r", toolName: "read_task_variant", input: '{"language":"pt-BR"}' }], finishReason: "tool-calls" as const },
    { content: [{ type: "text" as const, text: "PRIVATE-ANSWER" }], finishReason: "stop" as const },
  ]
  const model: Exclude<ReturnType<LanguageModelResolver["languageModel"]>, string> = {
    specificationVersion: "v2", provider: unitModel.provider, modelId: unitModel.modelId, supportedUrls: {},
    doGenerate: async () => ({ ...turns.shift()!, usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 }, warnings: [] }),
    doStream: async () => { throw new Error("Not used") },
  }
  globalThis.AI_SDK_LOG_WARNINGS = warning => { warned.push(warning) }
  try {
    expect(await execute(w, f, runId, { resolveModel: { languageModel: () => model } })).toMatchObject({ outcome: "succeeded", steps: 2, usage: { costMicros: 400 } })
  } finally { globalThis.AI_SDK_LOG_WARNINGS = undefined }
  expect(warned).toEqual([{ warnings: [expect.objectContaining({ type: "compatibility" })], provider: unitModel.provider, model: unitModel.modelId }])
  expect(JSON.stringify(warned)).not.toContain("PRIVATE")
})

it("G10: a handler that ignores the cancellation does not hold the worker, and its late answer is not recorded", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const host = cancellations()
  let aborted = false
  const tool = externalTool(async ({ signal }) => {
    signal!.addEventListener("abort", () => { aborted = true })
    unwrap(await two.cancelRun(f.editor, { runId }))
    host.deliver(runId)
    return new Promise(() => {})
  })
  const model = scripted(() => ask(["look", alias(model, "host_lookup"), { term: "a" }]))
  expect(await execute(w, f, runId, { model, cancellation: host.port, executeExternalTool: tool.handler })).toMatchObject({ outcome: "cancelled", steps: 1 })
  expect(aborted).toBe(true)
  expect(await calls(f, runId)).toMatchObject([{ situation: "allowed", status: null }])
})

it("G10: a call that the provider ran by itself is not a tool of the run", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const model = scripted(answer([{ type: "tool-call", toolCallId: "web", toolName: "web_search", input: "{}", providerExecuted: true, dynamic: true }], "tool-calls"))
  expect(await execute(w, f, runId, { model })).toMatchObject({ outcome: "failed", code: "tool_error" })
  expect(await calls(f, runId)).toEqual([])
})
