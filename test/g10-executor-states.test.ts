import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest"
import { APICallError } from "ai"
import {
  budget, createAgentsWorld, events, expectEnded, fixture, holdBefore, inStore, refusal, runRow, terminalEvents, unitModel, untilBlocked, type AgentsWorld, type Fixture, type Service,
} from "./support/agents.ts"
import { ask, cancellations, controlledTimers, execute, externalTool, hanging, ok, received, say, scripted, type CallOptions } from "./support/executor.ts"
import { unwrap } from "./support/world.ts"

// One test per relevant cell of the state table of the executor loop (spec 004, "Estados do laço do executor").
let w: AgentsWorld
let one: Service
let two: Service
beforeAll(async () => { w = await createAgentsWorld(); [one, two] = w.services as [Service, Service] })
afterAll(async () => {
  expect(w.world.lockViolations).toEqual([])
  await w?.close()
})

const steps = (f: Fixture, runId: string) => inStore(w, tx => tx.listRunSteps(f.org.id, runId))
const read = (id = "read") => [id, "read_task_variant", { language: "pt-BR" }] as [string, string, unknown]
const named = (options: CallOptions, prefix: string) => options.tools!.find(tool => tool.name.startsWith(prefix))!.name
const nothing = { inputTokens: 0, outputTokens: 0, costMicros: 0, durationMs: expect.any(Number) }
const free = { settled: 0, reserved: 0 }

const failure = (options: { statusCode?: number; responseHeaders?: Record<string, string>; cause?: unknown }) =>
  new APICallError({ message: "PROVIDER-SECRET", url: "https://provider.test", requestBodyValues: {}, isRetryable: true, ...options })
const coded = (code: string) => Object.assign(new Error(code), { code })
/** As `fetch` reports it for a name with an IPv4 and an IPv6 address. */
const refusedEverywhere = Object.assign(new AggregateError([coded("ECONNREFUSED"), coded("ECONNREFUSED")]), { code: "ECONNREFUSED" })
const refusals = {
  "a rate limit (429)": failure({ statusCode: 429 }), "a busy provider (503)": failure({ statusCode: 503 }), "an overload (529)": failure({ statusCode: 529 }),
  "a refused connection": failure({ cause: refusedEverywhere }), "an unknown host": failure({ cause: coded("ENOTFOUND") }),
}
const ambiguous = { "a server error (500)": failure({ statusCode: 500 }), "a dropped connection": failure({ cause: coded("UND_ERR_SOCKET") }) }

/** Turn that always fails, counting its calls. */
function failing(error: unknown) {
  const calls: true[] = []
  return { calls, turn: () => { calls.push(true); throw error } }
}

/** No test waits for real time, and none may leave a timer of the executor behind. */
let time: ReturnType<typeof controlledTimers>
let onWait: ((ms: number) => unknown) | undefined
beforeEach(() => { onWait = undefined; time = controlledTimers(ms => onWait ? onWait(ms) : time.advance(ms)) })
afterEach(async () => { expect(await time.restore()).toEqual([]) })
const retryAfter = (seconds: number, statusCode = 429) => failure({ statusCode, responseHeaders: { "retry-after": String(seconds) } })

it.each(Object.entries(ambiguous))("state: %s that never goes away is called three times with growing waits, charged once per call and ended once", async (_, error) => {
  const f = await fixture(w)
  const runId = await f.start()
  const { calls, turn } = failing(error)
  const result = await execute(w, f, runId, { model: scripted(...Array(20).fill(turn)) })
  expect(result).toMatchObject({ outcome: "failed", code: "model_error", endReason: "worker_failed", steps: 3 })
  expect(calls).toHaveLength(3)
  expect(time.waits).toEqual([1_000, 2_000])
  const charged = await steps(f, runId)
  expect(charged.map(step => [step.finishReason, step.inputTokens, step.costMicros === step.reservedMicros])).toEqual([["other", null, true], ["other", null, true], ["error", null, true]])
  expect(await budget(w, f.org.id)).toEqual({ settled: charged.reduce((sum, step) => sum + step.reservedMicros, 0), reserved: 0 })
  await expectEnded(w, f.org.id, runId, "failed", "worker_failed")
})

it.each(Object.entries(refusals))("state: %s that never goes away is called three times with growing waits and charges nothing", async (_, error) => {
  const f = await fixture(w)
  const runId = await f.start()
  const { calls, turn } = failing(error)
  expect(await execute(w, f, runId, { model: scripted(...Array(20).fill(turn)) })).toEqual({ outcome: "failed", code: "model_error", endReason: "worker_failed", steps: 1, usage: nothing })
  expect(calls).toHaveLength(3)
  expect(time.waits).toEqual([1_000, 2_000])
  expect(await steps(f, runId)).toMatchObject([{ inputTokens: 0, outputTokens: 0, costMicros: 0, finishReason: "error" }])
  expect(await budget(w, f.org.id)).toEqual(free)
  await expectEnded(w, f.org.id, runId, "failed", "worker_failed")
})

it("state: one failure and then an answer concludes the run; only the ambiguous one is charged", async () => {
  const f = await fixture(w)
  const [first, second] = [await f.start(), await f.start()]
  const lost = failing(ambiguous["a server error (500)"])
  expect(await execute(w, f, first, { model: scripted(lost.turn, say()) })).toMatchObject({ outcome: "succeeded", steps: 2 })
  const [charged] = await steps(f, first)
  expect(await budget(w, f.org.id)).toEqual({ settled: charged!.reservedMicros + 200, reserved: 0 })
  expect(await execute(w, f, second, { model: scripted(failing(refusals["a refused connection"]).turn, say()) })).toMatchObject({ outcome: "succeeded", steps: 1, usage: { costMicros: 200 } })
  expect(await budget(w, f.org.id)).toEqual({ settled: charged!.reservedMicros + 400, reserved: 0 })
})

it("state: a valid answer starts the count of failures again", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const [busy, lost] = [failing(refusals["an overload (529)"]).turn, failing(ambiguous["a server error (500)"]).turn]
  const model = scripted(busy, lost, ask(read()), lost, busy, say())
  expect(await execute(w, f, runId, { model })).toMatchObject({ outcome: "succeeded" })
  expect(model.doGenerateCalls).toHaveLength(6)
})

it("state: a wait asked by the provider is a minimum, and never shortens the growing wait", async () => {
  const f = await fixture(w)
  const fail = (headers: Record<string, string>) => failing(failure({ statusCode: 429, responseHeaders: headers })).turn
  const model = scripted(fail({ "retry-after": "0" }), fail({ "retry-after-ms": "2500" }), say())
  expect(await execute(w, f, await f.start(), { model })).toMatchObject({ outcome: "succeeded", steps: 1 })
  expect(time.waits).toEqual([1_000, 2_500])
})

it.each([["429", 429, false], ["500", 500, true]] as const)("state: %s with a retry-after of 120 s stops the attempt; nobody resumes before it, and no attempt or active time is lost", async (_, status, charges) => {
  const f = await fixture(w, { limits: { timeoutMs: 90_000, maxAttempts: 2 } })
  const runId = await f.start()
  const start = w.clock.current
  const model = scripted(failing(retryAfter(120, status)).turn)
  const result = await execute(w, f, runId, { model })
  const [step] = await steps(f, runId)
  const cost = charges ? step!.reservedMicros : 0
  expect(result).toEqual({ outcome: "failed", code: "retry_later", retryAt: new Date(start + 120_000), steps: 1, usage: { ...nothing, costMicros: cost } })
  expect(model.doGenerateCalls).toHaveLength(1)
  expect(await budget(w, f.org.id)).toEqual({ settled: cost, reserved: 0 })
  const queued = async () => (await events(w, f.org.id, "run.queued")).length

  // A host that ignores retryAt loops for free: no claim, no model call, no attempt, no event.
  w.clock.current = start + 119_999
  for (let turn = 0; turn < 5; turn++) {
    expect(await execute(w, f, runId, { instance: turn % 2, model: scripted() })).toEqual({ outcome: "failed", code: "lease", steps: 0 })
    unwrap(await one.reapRuns({}))
  }
  expect(await runRow(w, f.org.id, runId)).toMatchObject({ state: "running", currentAttempt: 1 })
  expect(await queued()).toBe(1)

  w.clock.current = start + 120_000
  unwrap(await one.reapRuns({}))
  expect(await runRow(w, f.org.id, runId)).toMatchObject({ state: "queued", currentAttempt: 1 })
  expect(await queued()).toBe(2)
  expect(await execute(w, f, runId, { model: scripted(say()) })).toMatchObject({ outcome: "succeeded", steps: 1 })
  expect(await runRow(w, f.org.id, runId)).toMatchObject({ currentAttempt: 2 })
  expect(await budget(w, f.org.id)).toEqual({ settled: cost + 200, reserved: 0 })
})

it("state: without an attempt left a long retry-after ends the run at once, and a waiting run can be cancelled", async () => {
  const f = await fixture(w)
  const last = await f.start({ limits: { maxAttempts: 1 } })
  expect(await execute(w, f, last, { model: scripted(failing(retryAfter(120)).turn) })).toEqual({ outcome: "failed", code: "model_error", endReason: "worker_failed", steps: 1, usage: nothing })
  await expectEnded(w, f.org.id, last, "failed", "worker_failed")
  const waiting = await f.start()
  expect(await execute(w, f, waiting, { model: scripted(failing(retryAfter(120)).turn) })).toMatchObject({ code: "retry_later" })
  unwrap(await two.cancelRun(f.editor, { runId: waiting }))
  await expectEnded(w, f.org.id, waiting, "cancelled", "cancelled")
  expect(await budget(w, f.org.id)).toEqual(free)
})

it.each([["past the end of its life", 10 ** 15], ["exactly at the end of its life", 600]])("state: a wait %s ends the run at once, without holding the lease", async (_, seconds) => {
  const f = await fixture(w)
  const runId = await f.start({ limits: { maxRunAgeMs: 600_000, timeoutMs: 60_000, approvalMs: 60_000 } })
  expect(await execute(w, f, runId, { model: scripted(failing(retryAfter(seconds)).turn) })).toEqual({ outcome: "failed", endReason: "max_age", steps: 1, usage: nothing })
  await expectEnded(w, f.org.id, runId, "failed", "max_age")
  expect(await budget(w, f.org.id)).toEqual(free)
})

it("state: a run that waits for the provider ends as soon as its agent is archived", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  expect(await execute(w, f, runId, { model: scripted(failing(retryAfter(3_600)).turn) })).toMatchObject({ code: "retry_later" })
  unwrap(await one.archiveAgent(f.editor, { agentId: f.agentId, expectedCurrentVersionId: f.agentVersionId }))
  unwrap(await two.reapRuns({}))
  await expectEnded(w, f.org.id, runId, "failed", "agent_archived")
  // A worker that is still in the middle of its attempt keeps its lease; only the wait ends early.
  const g = await fixture(w)
  const { runId: working } = await g.open()
  unwrap(await one.archiveAgent(g.editor, { agentId: g.agentId, expectedCurrentVersionId: g.agentVersionId }))
  unwrap(await two.reapRuns({}))
  expect(await runRow(w, g.org.id, working)).toMatchObject({ state: "running", endReason: null })
})

it.each([["an uncharged refusal", 429, false], ["an ambiguous failure", 500, true]] as const)("state: the signal stops the wait after %s at once", async (_, status, charges) => {
  const f = await fixture(w)
  const runId = await f.start()
  const shutdown = new AbortController()
  const { calls, turn } = failing(retryAfter(30, status))
  // The clock never moves: only the signal can end this wait.
  onWait = () => shutdown.abort()
  const result = await execute(w, f, runId, { model: scripted(turn), signal: shutdown.signal })
  expect(time.waits).toEqual([30_000])
  expect(result).toMatchObject({ outcome: "cancelled", steps: 1 })
  expect(result.endReason).toBeUndefined()
  expect(calls).toHaveLength(1)
  const [step] = await steps(f, runId)
  expect(await budget(w, f.org.id)).toEqual({ settled: charges ? step!.reservedMicros : 0, reserved: 0 })
  expect(await runRow(w, f.org.id, runId)).toMatchObject({ state: "running", endReason: null })
})

it("state: a cancellation during the wait ends as cancelled and releases an uncharged reservation", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const host = cancellations()
  const { turn } = failing(retryAfter(30))
  onWait = async () => { unwrap(await two.cancelRun(f.editor, { runId })); host.deliver(runId) }
  expect(await execute(w, f, runId, { model: scripted(turn), cancellation: host.port })).toEqual({ outcome: "cancelled", endReason: "cancelled", steps: 1, usage: nothing })
  expect(await budget(w, f.org.id)).toEqual(free)
  await expectEnded(w, f.org.id, runId, "cancelled", "cancelled")
})

it.each([["an uncharged refusal", 429, false], ["an ambiguous failure", 500, true]] as const)("state: the deadline during the wait after %s ends the run as deadline, once", async (_, status, charges) => {
  const f = await fixture(w, { limits: { timeoutMs: 1_000 } })
  const runId = await f.start()
  const { calls, turn } = failing(retryAfter(30, status))
  onWait = () => { w.clock.advance(1_000); time.advance(1_000) }
  expect(await execute(w, f, runId, { model: scripted(turn) })).toMatchObject({ outcome: "failed", endReason: "deadline", steps: 1 })
  expect(calls).toHaveLength(1)
  const [step] = await steps(f, runId)
  expect(await budget(w, f.org.id)).toEqual({ settled: charges ? step!.reservedMicros : 0, reserved: 0 })
  await expectEnded(w, f.org.id, runId, "failed", "deadline")
})

it("state: a lease lost during the wait stops this worker without a call or a write", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const { calls, turn } = failing(retryAfter(30, 500))
  onWait = async () => { w.clock.advance(61_000); await f.claim(runId, { instance: 1 }); time.advance(29_000) }
  expect(await execute(w, f, runId, { model: scripted(turn) })).toMatchObject({ outcome: "failed", code: "lease", steps: 1 })
  expect(calls).toHaveLength(1)
  expect(await runRow(w, f.org.id, runId)).toMatchObject({ state: "running", currentAttempt: 2 })
  expect(await steps(f, runId)).toHaveLength(1)
})

it("state: a reservation whose request was never sent is released", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const shutdown = new AbortController()
  const model = scripted(say())
  // The SDK asks the model for this while it prepares the request, after the reservation.
  Object.defineProperty(model, "supportedUrls", { get: () => { shutdown.abort(); return {} } })
  expect(await execute(w, f, runId, { model, signal: shutdown.signal })).toEqual({ outcome: "cancelled", steps: 1, usage: nothing })
  expect(model.doGenerateCalls).toHaveLength(0)
  expect(await budget(w, f.org.id)).toEqual(free)
})

it.each(["the signal", "a cancellation", "the deadline"] as const)("state: %s while the reservation commits leaves nothing charged for a request that was never sent", async cause => {
  const f = await fixture(w, { limits: { timeoutMs: 1_000 } })
  const runId = await f.start()
  const host = cancellations()
  const shutdown = new AbortController()
  const paused = holdBefore(w, "insertRunStep", 0)
  const model = scripted()
  const running = execute(w, f, runId, { model, signal: shutdown.signal, cancellation: host.port })
  await paused.arrived
  if (cause === "the signal") shutdown.abort()
  // The cancellation waits for the row that the reservation holds, so it is delivered first and confirmed after it.
  const cancelling = cause === "a cancellation" ? two.cancelRun(f.editor, { runId }) : null
  if (cancelling) { await untilBlocked(w); host.deliver(runId) }
  if (cause === "the deadline") { w.clock.advance(1_000); time.advance(1_000) }
  paused.release()
  const result = await running
  if (cancelling) unwrap(await cancelling)
  expect(model.doGenerateCalls).toHaveLength(0)
  expect(await budget(w, f.org.id)).toEqual(free)
  expect(await steps(f, runId)).toMatchObject([{ costMicros: 0, inputTokens: 0, outputTokens: 0 }])
  if (cause === "the signal") {
    expect(result).toEqual({ outcome: "cancelled", steps: 1, usage: nothing })
    expect(await runRow(w, f.org.id, runId)).toMatchObject({ state: "running", endReason: null })
  } else if (cause === "a cancellation") {
    expect(result).toMatchObject({ outcome: "cancelled", endReason: "cancelled" })
    await expectEnded(w, f.org.id, runId, "cancelled", "cancelled")
  } else await expectEnded(w, f.org.id, runId, "failed", "deadline")
})

it("state: a reservation that takes longer than the grace of a stopping worker is still released when it commits", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const shutdown = new AbortController()
  const paused = holdBefore(w, "insertRunStep", 0)
  const running = execute(w, f, runId, { model: scripted(), signal: shutdown.signal })
  await paused.arrived
  shutdown.abort()
  time.advance(5_000)
  expect(await running).toEqual({ outcome: "cancelled", steps: 0 })
  paused.release()
  await vi.waitFor(async () => expect(await steps(f, runId)).toMatchObject([{ costMicros: 0, finishReason: "other" }]))
  expect(await budget(w, f.org.id)).toEqual(free)
})

it("state: five runs in the same outage leave the month of the organization untouched", async () => {
  // Holds five reservations at a time, not six.
  const f = await fixture(w, { budget: 100_000 })
  const runs = await Promise.all(Array.from({ length: 5 }, () => f.start()))
  const errors = Object.values(refusals)
  const results = await Promise.all(runs.map((runId, index) => execute(w, f, runId, { instance: index % 2, model: scripted(...Array(20).fill(failing(errors[index]).turn)) })))
  for (const result of results) expect(result).toMatchObject({ code: "model_error", endReason: "worker_failed", usage: { costMicros: 0 } })
  expect(await budget(w, f.org.id)).toEqual(free)
  expect(await execute(w, f, await f.start(), { model: scripted(say()) })).toMatchObject({ outcome: "succeeded" })
})

it("state: a stop right after the final answer still concludes the run, with or without memory", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const shutdown = new AbortController()
  const settle = one.settleStep
  const spy = vi.spyOn(one, "settleStep").mockImplementation(async (ctx, input) => { shutdown.abort(); return settle(ctx, input) })
  const model = scripted(say())
  try { await execute(w, f, runId, { model, signal: shutdown.signal }) } finally { spy.mockRestore() }
  w.clock.advance(61_000)
  expect(await execute(w, f, runId, { model: scripted() })).toMatchObject({ outcome: "succeeded", endReason: "completed", steps: 0 })
  expect(model.doGenerateCalls).toHaveLength(1)
  await expectEnded(w, f.org.id, runId, "succeeded", "completed")
})

it("state: an approval that expires while its step is open is told to the model, and the run goes on", async () => {
  const long = await createAgentsWorld({ instances: 1, limits: { leaseMs: 600_000, approvalMs: 60_000 } })
  try {
    const [service] = long.services as [Service]
    const f = await fixture(long)
    const runId = await f.start()
    const tool = externalTool(async () => {
      for (;;) if (unwrap(await service.getRun(f.editor, { runId })).approvals.length > 0) break
      long.clock.advance(61_000)
      unwrap(await service.reapRuns({}))
      return ok("found")
    })
    const model = scripted(options => ask(["send", named(options, "mcp_crm"), { note: "x" }], ["look", named(options, "host_lookup"), { term: "a" }]), say())
    expect(await execute(long, f, runId, { model, executeExternalTool: tool.handler })).toMatchObject({ outcome: "succeeded", steps: 2 })
    expect(Object.fromEntries(received(model.doGenerateCalls[1]!))).toMatchObject({ send: { type: "json", value: { kind: "denied", reason: "expired" } }, look: { value: "found" } })
    expect(tool.calls).toHaveLength(1)
  } finally { await long.close() }
})

it("state: the deadline while an approved call is resumed ends the run as deadline, once", async () => {
  const f = await fixture(w, { limits: { timeoutMs: 1_000 } })
  const runId = await f.start()
  expect(await execute(w, f, runId, { model: scripted(options => ask(["send", named(options, "mcp_crm"), { note: "x" }])) })).toMatchObject({ outcome: "awaiting_approval" })
  const [approval] = unwrap(await one.getRun(f.editor, { runId })).approvals
  unwrap(await one.decideApproval(f.editor, { approvalId: approval!.approvalId, decision: "approved" }))
  const tool = externalTool(({ signal }) => new Promise((_, reject) => {
    signal!.addEventListener("abort", () => reject(new Error("stopped")), { once: true })
    w.clock.advance(1_000)
    time.advance(1_000)
  }))
  const model = scripted()
  expect(await execute(w, f, runId, { model, executeExternalTool: tool.handler })).toEqual({ outcome: "failed", endReason: "deadline", steps: 0 })
  await expectEnded(w, f.org.id, runId, "failed", "deadline")
})

it("state: a defect after the answer is thrown only after the real usage was settled", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  w.before.set("insertRunToolCall", () => { throw new TypeError("defect") })
  try { await expect(execute(w, f, runId, { model: scripted(ask(read())) })).rejects.toThrow("defect") } finally { w.before.delete("insertRunToolCall") }
  expect(await steps(f, runId)).toMatchObject([{ inputTokens: 100, outputTokens: 50, costMicros: 200 }])
  expect(await budget(w, f.org.id)).toEqual({ settled: 200, reserved: 0 })
  expect(await terminalEvents(w, f.org.id, runId)).toEqual([])
})

it("state: a defect while the model works is thrown, and the reservation waits for the reaper", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const model = scripted(hanging(() => { w.before.set("renewRunAttempt", () => { throw new TypeError("defect") }); time.advance(2_000) }))
  try { await expect(execute(w, f, runId, { model })).rejects.toThrow("defect") } finally { w.before.delete("renewRunAttempt") }
  expect(await steps(f, runId)).toMatchObject([{ settledAt: null }])
  w.clock.advance(61_000)
  unwrap(await one.reapRuns({}))
  const [step] = await steps(f, runId)
  expect(step).toMatchObject({ costMicros: step!.reservedMicros, finishReason: null })
})

it.each(["claimRun", "reserveStep", "callRunTool", "renewLease"] as const)("state: once stopped, the worker never calls %s again", async command => {
  const f = await fixture(w)
  const runId = await f.start()
  const shutdown = new AbortController()
  const spy = vi.spyOn(one, command).mockImplementation(async () => { shutdown.abort(); return { ok: false as const, error: { code: "unavailable" as const, message: "down", retryable: true } } })
  const model = command === "renewLease" ? scripted(hanging(() => { time.advance(2_000) })) : scripted(ask(read()))
  try {
    expect(await execute(w, f, runId, { model, signal: shutdown.signal })).toMatchObject({ outcome: "cancelled" })
    time.advance(60_000)
    expect(spy).toHaveBeenCalledTimes(1)
  } finally { spy.mockRestore() }
})

it("state: a stop during the claim leaves the reservation unasked", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const shutdown = new AbortController()
  const claim = one.claimRun
  const spies = [vi.spyOn(one, "claimRun").mockImplementation(async (ctx, input) => { const result = await claim(ctx, input); shutdown.abort(); return result }), vi.spyOn(one, "reserveStep")]
  try {
    expect(await execute(w, f, runId, { model: scripted(), signal: shutdown.signal })).toEqual({ outcome: "cancelled", steps: 0 })
    expect(spies[1]).not.toHaveBeenCalled()
  } finally { for (const spy of spies) spy.mockRestore() }
})

const real = { inputTokens: 100, outputTokens: 50, costMicros: 200 }

it("state: a requested approval settles the real usage and leaves the run waiting; granting it while the step is open is refused", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const early: unknown[] = []
  const tool = externalTool(async () => {
    const [approval] = unwrap(await two.getRun(f.editor, { runId })).approvals
    early.push(approval!.actionable, refusal(await two.decideApproval(f.editor, { approvalId: approval!.approvalId, decision: "approved" })))
    return ok("found")
  })
  const model = scripted(options => ask(["send", named(options, "mcp_crm"), { note: "x" }], ["look", named(options, "host_lookup"), { term: "a" }]))
  // The SDK runs the calls of one answer at the same time: the lookup starts after the approval exists.
  const calling = one.callRunTool
  const requested = Promise.withResolvers<void>()
  const spy = vi.spyOn(one, "callRunTool").mockImplementation(async (ctx, input) => {
    if (input.toolCallId === "look") await requested.promise
    const result = await calling(ctx, input)
    if (input.toolCallId === "send") requested.resolve()
    return result
  })
  try { expect(await execute(w, f, runId, { model, executeExternalTool: tool.handler })).toMatchObject({ outcome: "awaiting_approval", steps: 1, usage: real }) } finally { spy.mockRestore() }
  expect(early).toEqual([false, "conflict:not_awaiting_approval"])
  expect(await runRow(w, f.org.id, runId)).toMatchObject({ state: "awaiting_approval", endReason: null })
  expect(await budget(w, f.org.id)).toEqual({ settled: 200, reserved: 0 })
  // The same person decides it once the run waits.
  const [approval] = unwrap(await one.getRun(f.editor, { runId })).approvals
  unwrap(await one.decideApproval(f.editor, { approvalId: approval!.approvalId, decision: "approved" }))
  expect(await runRow(w, f.org.id, runId)).toMatchObject({ state: "queued" })
})

it.each([
  ["a finishReason of error", () => ({ ...ask(read()), finishReason: { unified: "error" as const, raw: undefined } }), "model_error", 200, 0],
  ["usage above the absolute ceiling", () => ({ ...ask(read()), usage: { ...say().usage, inputTokens: { ...say().usage.inputTokens, total: 1_000_000_001 } } }), "model_error", null, 0],
  ["a tool that the run does not have", () => ask(read(), ["bad", "publish_revision", {}]), "tool_error", 200, 0],
  ["an answer cut in the middle of its calls", () => ({ ...ask(read()), finishReason: { unified: "length" as const, raw: undefined } }), "invalid_output", 200, 0],
] as const)("state: %s ends the run once, charged as the table says", async (_, turn, code, cost, calls) => {
  const f = await fixture(w)
  const runId = await f.start()
  const model = scripted(turn as () => ReturnType<typeof say>, say())
  expect(await execute(w, f, runId, { model })).toMatchObject({ outcome: "failed", code, endReason: "worker_failed", steps: 1 })
  expect(model.doGenerateCalls).toHaveLength(1)
  const [step] = await steps(f, runId)
  expect(step!.costMicros).toBe(cost ?? step!.reservedMicros)
  expect(await budget(w, f.org.id)).toEqual({ settled: step!.costMicros, reserved: 0 })
  expect(await inStore(w, tx => tx.listRunToolCalls(f.org.id, runId))).toHaveLength(calls)
  await expectEnded(w, f.org.id, runId, "failed", "worker_failed")
})

it("state: a stop after an answer with tools charges the real usage and leaves the run to the next worker", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const shutdown = new AbortController()
  const settle = one.settleStep
  const spy = vi.spyOn(one, "settleStep").mockImplementation(async (ctx, input) => { shutdown.abort(); return settle(ctx, input) })
  try { expect(await execute(w, f, runId, { model: scripted(ask(read())), signal: shutdown.signal })).toMatchObject({ outcome: "cancelled", steps: 1, usage: real }) } finally { spy.mockRestore() }
  expect(await runRow(w, f.org.id, runId)).toMatchObject({ state: "running", endReason: null })
  w.clock.advance(61_000)
  expect(await execute(w, f, runId, { model: scripted(say()) })).toMatchObject({ outcome: "succeeded", steps: 1 })
  expect(await budget(w, f.org.id)).toEqual({ settled: 400, reserved: 0 })
})

it.each([["refusal", 429, false], ["ambiguous failure", 500, true]] as const)("state: a long retry-after of a %s on the last step ends the run as step_limit, without holding the lease", async (_, status, charges) => {
  const f = await fixture(w, { limits: { maxSteps: 1 } })
  const runId = await f.start()
  const model = scripted(failing(retryAfter(120, status)).turn)
  expect(await execute(w, f, runId, { model })).toMatchObject({ outcome: "failed", endReason: "step_limit", steps: 1 })
  const [step] = await steps(f, runId)
  expect(await budget(w, f.org.id)).toEqual({ settled: charges ? step!.reservedMicros : 0, reserved: 0 })
  await expectEnded(w, f.org.id, runId, "failed", "step_limit")
})

it("item 7: a pause leaves neither its timer nor its listener behind, whether it ends by itself or is aborted", async () => {
  const f = await fixture(w)
  const quiet = refusals["an overload (529)"]
  expect(await execute(w, f, await f.start(), { model: scripted(failing(quiet).turn, failing(quiet).turn, say()) })).toMatchObject({ outcome: "succeeded" })
  expect(await time.restore()).toEqual([])
  time = controlledTimers(() => shutdown.abort())
  const shutdown = new AbortController()
  expect(await execute(w, f, await f.start(), { model: scripted(failing(quiet).turn), signal: shutdown.signal })).toMatchObject({ outcome: "cancelled" })
  // `afterEach` checks the second part.
  expect(time.waits).toEqual([1_000])
})

it.each([["cancelRun", "the wait"], ["cancelRun", "the other"], ["archiveAgent", "the wait"], ["archiveAgent", "the other"]] as const)(
  "item 7: %s against the start of a long wait ends the run once when %s commits first", async (command, first) => {
    const f = await fixture(w)
    const runId = await f.start()
    const other = () => command === "cancelRun" ? two.cancelRun(f.editor, { runId })
      : two.archiveAgent(f.editor, { agentId: f.agentId, expectedCurrentVersionId: f.agentVersionId })
    // Both stop with the row locked: the wait after it read the run, the other command before it writes.
    const until = w.clock.current + 120_000
    const paused = first === "the wait" ? holdBefore(w, "renewRunAttempt", 0, (args: unknown[]) => (args[3] as Date).getTime() === until)
      : holdBefore(w, command === "cancelRun" ? "updateRun" : "archiveAgent", 1)
    let crossing: ReturnType<typeof other> | undefined
    const settle = one.settleStep
    const spy = vi.spyOn(one, "settleStep").mockImplementation(async (ctx, input) => {
      const result = await settle(ctx, input)
      if (first === "the other") { crossing = other(); await paused.arrived }
      return result
    })
    try {
      const running = execute(w, f, runId, { model: scripted(failing(retryAfter(120)).turn) })
      await paused.arrived
      if (first === "the wait") crossing = other()
      await untilBlocked(w)
      paused.release()
      unwrap(await crossing! as Awaited<ReturnType<Service["cancelRun"]>>)
      const result = await running
      if (first === "the wait") expect(result).toMatchObject({ code: "retry_later" })
      else expect(result).toMatchObject({ endReason: command === "cancelRun" ? "cancelled" : "agent_archived" })
    } finally { spy.mockRestore() }
    if (command === "archiveAgent" && first === "the wait") unwrap(await one.reapRuns({}))
    await expectEnded(w, f.org.id, runId, command === "cancelRun" ? "cancelled" : "failed", command === "cancelRun" ? "cancelled" : "agent_archived")
    expect(await budget(w, f.org.id)).toEqual(free)
  },
)

it("item 7: a reservation that only fits after a refused one is given back waits for it and gets the whole grant", async () => {
  // Room for one full reservation, not for two.
  const f = await fixture(w, { budget: 30_000 })
  const [refused, next] = [await f.start(), await f.start()]
  const returning = holdBefore(w, "settleRunStep", 0)
  const first = execute(w, f, refused, { model: scripted(failing(retryAfter(120)).turn) })
  await returning.arrived // it holds the budget rows, with its reservation still on them
  const second = execute(w, f, next, { instance: 1, model: scripted(say()) })
  await untilBlocked(w)
  returning.release()
  expect(await first).toMatchObject({ code: "retry_later", usage: { costMicros: 0 } })
  expect(await second).toMatchObject({ outcome: "succeeded", steps: 1 })
  expect((await steps(f, next))[0]!.grantedMaxOutputTokens).toBe(unitModel.maxOutputTokens)
  expect(await budget(w, f.org.id)).toEqual({ settled: 200, reserved: 0 })
})
