import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest"
import { APICallError } from "ai"
import type { ExternalToolCall } from "../src/ai/index.ts"
import {
  budget, createAgentsWorld, delegation, events, expectEnded, fixture, holdBefore, inStore, revokeExecution, runRow, type AgentsWorld, type Fixture, type Service,
} from "./support/agents.ts"
import { ask, execute, externalTool, hostMemory, ok, received, say, scripted, type CallOptions } from "./support/executor.ts"
import { content, unwrap } from "./support/world.ts"

let w: AgentsWorld
let bare: AgentsWorld
let one: Service
let memory = hostMemory()
const port = { fence: (i: never) => memory.port.fence(i), load: (i: never) => memory.port.load(i), save: (i: never) => memory.port.save(i), remove: (i: never) => memory.port.remove(i) }
beforeAll(async () => {
  w = await createAgentsWorld({ memory: port as never })
  bare = await createAgentsWorld()
  one = w.services[0]!
})
beforeEach(() => { memory = hostMemory() })
afterAll(async () => {
  for (const world of [w, bare]) {
    expect(world.world.lockViolations).toEqual([])
    await world.close()
  }
})

const named = (options: CallOptions, prefix: string) => options.tools!.find(tool => tool.name.startsWith(prefix))!.name
const read = (toolCallId = "read") => [toolCallId, "read_task_variant", { language: "pt-BR" }] as [string, string, unknown]
const send = (id: string) => (options: CallOptions) => ask([id, named(options, "mcp_crm"), { note: id }], read(`read-${id}`))
const decide = async (world: AgentsWorld, f: Fixture, runId: string, decision: "approved" | "denied") => {
  const service = world.services[0]!
  for (const item of unwrap(await service.getRun(f.editor, { runId })).approvals.filter(item => item.state === "pending")) unwrap(await service.decideApproval(f.editor, { approvalId: item.approvalId, decision }))
}
const required = async (f: Fixture, runId: string) => (await inStore(w, tx => tx.getRunMemory(f.org.id, runId, false)))!.required

it("G10: the conversation of a settled step comes back in another instance, with the approved call answered before the model", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  w.world.telemetry.length = 0
  expect(await execute(w, f, runId, { model: scripted(send("a")) })).toMatchObject({ outcome: "awaiting_approval" })
  // Declared first, saved while the lease was alive, settled last.
  expect(memory.log).toEqual(["fence:1", "save:0"])
  const commands = w.world.telemetry.map(event => event.command)
  expect(commands.indexOf("registerMemoryWrite")).toBeLessThan(commands.indexOf("settleStep"))
  expect(await required(f, runId)).toBe(true)
  await decide(w, f, runId, "approved")
  const tool = externalTool(() => ok("sent"))
  const model = scripted(say())
  expect(await execute(w, f, runId, { instance: 1, model, executeExternalTool: tool.handler })).toMatchObject({ outcome: "succeeded", steps: 1 })
  expect(memory.log).toEqual(["fence:1", "save:0", "fence:2", "load:0", "save:1"])
  expect(tool.calls).toHaveLength(1)
  const [options] = model.doGenerateCalls
  // The same turn, now complete: both calls of the model, each with exactly one result.
  expect(options!.prompt.map(message => message.role)).toEqual(["system", "user", "assistant", "tool"])
  expect(received(options!)).toMatchObject([["read-a", { type: "json" }], ["a", { type: "text", value: "sent" }]])
  expect(JSON.stringify(options!.prompt)).not.toContain("Already done")
  expect(memory.log.some(entry => entry.startsWith("remove"))).toBe(false)
})

it.each(["with memory", "without memory"] as const)("G10: a different model in another instance repeats no effect, budget or proposal %s", async mode => {
  const world = mode === "with memory" ? w : bare
  const f = await fixture(world)
  const runId = await f.start()
  const first = scripted(ask(["p", "propose_revision", { content: content("Primeira", "primeira") }]), send("a"))
  expect(await execute(world, f, runId, { model: first })).toMatchObject({ outcome: "awaiting_approval", steps: 2 })
  await decide(world, f, runId, "approved")
  const tool = externalTool(() => ok("sent"))
  const other = scripted(options => { expect(JSON.stringify(options.prompt)).toContain("sent"); return ask(read("again")) }, say())
  expect(await execute(world, f, runId, { instance: 1, model: other, executeExternalTool: tool.handler })).toMatchObject({ outcome: "succeeded", steps: 2 })
  expect(tool.calls.map((call: ExternalToolCall) => [call.args, call.idempotencyKey])).toEqual([[{ note: "a" }, `${runId}:a`]])
  expect(await world.world.db.fresh("SELECT tool_call_id FROM scriptum_proposals WHERE run_id = $1", [runId])).toEqual([{ tool_call_id: "p" }])
  expect((await inStore(world, tx => tx.listRunSteps(f.org.id, runId))).map(step => [step.stepIndex, step.attempt])).toEqual([[0, 1], [1, 1], [2, 2], [3, 2]])
  expect(await budget(world, f.org.id)).toEqual({ settled: 800, reserved: 0 })
  if (mode === "without memory") expect(JSON.stringify(other.doGenerateCalls[0]!.prompt)).toMatch(/Already done.*propose_revision/)
})

it.each(["denied", "expired"] as const)("G10: a %s call reaches the model once, even if the attempt that asked for it died first", async outcome => {
  const f = await fixture(w)
  const runId = await f.start()
  await execute(w, f, runId, { model: scripted(send("a")) })
  if (outcome === "denied") await decide(w, f, runId, "denied")
  else {
    w.clock.advance(7 * 86_400_000)
    unwrap(await one.reapRuns({}))
  }
  // The second attempt gets the refusal and dies before it calls the model.
  const asked = vi.spyOn(one, "callRunTool")
  const paused = holdBefore(w, "insertRunStep", 0)
  const stop = new AbortController()
  const dying = execute(w, f, runId, { model: scripted(), signal: stop.signal })
  await paused.arrived
  stop.abort()
  paused.release()
  // The step it had reserved is given back.
  expect(await dying).toMatchObject({ outcome: "cancelled", steps: 1, usage: { costMicros: 0 } })
  expect(asked.mock.calls.map(([, input]) => input.toolCallId)).toEqual(["a"])
  asked.mockRestore()
  w.clock.advance(61_000)
  const tool = externalTool()
  const before = await events(w, f.org.id)
  const model = scripted(ask(read("later")), say())
  expect(await execute(w, f, runId, { model, executeExternalTool: tool.handler })).toMatchObject({ outcome: "succeeded" })
  for (const options of model.doGenerateCalls) {
    expect(received(options).filter(([id]) => id === "a")).toEqual([["a", { type: "json", value: { kind: "denied", reason: outcome } }]])
  }
  expect(tool.calls).toEqual([])
  expect((await events(w, f.org.id)).slice(before.length).map(event => event.type)).toEqual(["run.started", "run.succeeded"])
  expect((await inStore(w, tx => tx.listRunToolCalls(f.org.id, runId))).filter(call => call.toolCallId === "a")).toMatchObject([{ situation: outcome, status: null, bytes: null }])
})

it("G10: an entry saved by a step that nobody settled is ignored: the run restarts from its last settled step", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const arrived = Promise.withResolvers<void>()
  const stop = new AbortController()
  memory.holdSave(({ stepIndex }) => { if (stepIndex === 1) { stop.abort(); arrived.resolve() } })
  // The worker stops with step 1 saved; the settlement never arrives.
  const settle = one.settleStep
  const lost = vi.spyOn(one, "settleStep").mockImplementation((ctx, input) => input.stepIndex === 1 ? new Promise(() => {}) : settle(ctx, input))
  void execute(w, f, runId, { model: scripted(ask(read("first")), ask(read("lost"))), signal: stop.signal })
  await arrived.promise
  await vi.waitFor(() => expect(memory.entries(runId).size).toBe(2))
  lost.mockRestore()
  memory.holdSave(undefined)
  w.clock.advance(61_000)
  // The reaper charges the step, but that is not the word of its worker.
  unwrap(await one.reapRuns({}))
  expect((await inStore(w, tx => tx.listRunSteps(f.org.id, runId))).map(step => step.finishReason)).toEqual(["tool-calls", null])
  const model = scripted(say())
  expect(await execute(w, f, runId, { model })).toMatchObject({ outcome: "succeeded" })
  expect(memory.log.filter(entry => entry.startsWith("load"))).toEqual(["load:0"])
  expect(received(model.doGenerateCalls[0]!).map(([id]) => id)).toEqual(["first"])
  // What the lost step read is gone, and may be read again.
  expect(JSON.stringify(model.doGenerateCalls[0]!.prompt.at(-1))).toMatch(/read again/)
})

it("G10: stopping the worker while a tool works keeps the conversation and decides that call again with the same key", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const stop = new AbortController()
  const tool = externalTool(() => { stop.abort(); throw new Error("stopped") })
  const model = scripted(ask(read("first")), options => ask(["look", named(options, "host_lookup"), { term: "a" }]))
  expect(await execute(w, f, runId, { model, executeExternalTool: tool.handler, signal: stop.signal })).toMatchObject({ outcome: "cancelled", steps: 2 })
  w.clock.advance(61_000)
  const next = scripted(say())
  const again = externalTool(() => ok("found"))
  expect(await execute(w, f, runId, { model: next, executeExternalTool: again.handler })).toMatchObject({ outcome: "succeeded" })
  expect([...tool.calls, ...again.calls].map(call => call.idempotencyKey)).toEqual([`${runId}:look`, `${runId}:look`])
  expect(received(next.doGenerateCalls[0]!)).toMatchObject([["first", { type: "json" }], ["look", { type: "text", value: "found" }]])
  expect(await budget(w, f.org.id)).toEqual({ settled: 600, reserved: 0 })
})

it.each([["an ambiguous failure", 500], ["an uncharged refusal", 429]])("state: after %s the next attempt still gets the last saved conversation", async (_, statusCode) => {
  const f = await fixture(w)
  const runId = await f.start()
  const stop = new AbortController()
  const failing = () => { setTimeout(() => stop.abort(), 100); throw new APICallError({ message: "down", url: "https://provider.test", requestBodyValues: {}, statusCode, isRetryable: true, responseHeaders: { "retry-after": "30" } }) }
  expect(await execute(w, f, runId, { model: scripted(ask(read("first")), failing), signal: stop.signal })).toMatchObject({ outcome: "cancelled", steps: 2 })
  w.clock.advance(61_000)
  const next = scripted(say())
  expect(await execute(w, f, runId, { model: next })).toMatchObject({ outcome: "succeeded", steps: 1 })
  expect(received(next.doGenerateCalls[0]!).map(([id]) => id)).toEqual(["first"])
  expect(JSON.stringify(next.doGenerateCalls[0]!.prompt)).not.toContain("Already done")
})

it("state: a worker that dies between the final answer and the end leaves a run that concludes without the model", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const dying = vi.spyOn(one, "finishRun").mockRejectedValueOnce(new Error("process killed"))
  await expect(execute(w, f, runId, { model: scripted(ask(read()), say()) })).rejects.toThrow("process killed")
  dying.mockRestore()
  w.clock.advance(61_000)
  expect(await execute(w, f, runId, { model: scripted() })).toEqual({ outcome: "succeeded", endReason: "completed", steps: 0 })
  await expectEnded(w, f.org.id, runId, "succeeded", "completed")
})

it("state: a defect of the memory after the answer is thrown only after the real usage was settled", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const broken = vi.spyOn(one, "registerMemoryWrite").mockRejectedValueOnce(new TypeError("defect"))
  await expect(execute(w, f, runId, { model: scripted(ask(read())) })).rejects.toThrow("defect")
  broken.mockRestore()
  expect(await budget(w, f.org.id)).toEqual({ settled: 200, reserved: 0 })
})

it("G10: a crash after the effect and before its record delivers the same key again, without a new approval", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  await execute(w, f, runId, { model: scripted(send("a")) })
  await decide(w, f, runId, "approved")
  const stop = new AbortController()
  const crashing = externalTool(() => { stop.abort(); throw new Error("process killed") })
  expect(await execute(w, f, runId, { model: scripted(), executeExternalTool: crashing.handler, signal: stop.signal })).toMatchObject({ outcome: "cancelled", steps: 0 })
  expect((await inStore(w, tx => tx.getRunToolCall(f.org.id, runId, "a")))).toMatchObject({ situation: "approved", status: null })
  w.clock.advance(61_000)
  // This one records it and dies before the model reads the answer.
  const recorded = new AbortController()
  const record = one.recordToolResult
  const spy = vi.spyOn(one, "recordToolResult").mockImplementation(async (...args) => { const result = await record(...args); recorded.abort(); return result })
  const second = externalTool(() => ok("sent"))
  await execute(w, f, runId, { model: scripted(), executeExternalTool: second.handler, signal: recorded.signal })
  spy.mockRestore()
  expect([...crashing.calls, ...second.calls].map(call => call.idempotencyKey)).toEqual([`${runId}:a`, `${runId}:a`])
  w.clock.advance(61_000)
  const third = externalTool()
  const model = scripted(say())
  expect(await execute(w, f, runId, { model, executeExternalTool: third.handler })).toMatchObject({ outcome: "succeeded" })
  expect(third.calls).toEqual([])
  expect(received(model.doGenerateCalls[0]!).find(([id]) => id === "a")).toEqual(["a", { type: "json", value: { status: "ok", bytes: 4, note: "The output was not kept" } }])
  expect(unwrap(await one.getRun(f.editor, { runId })).approvals).toHaveLength(1)
})

it.each([
  ["fails", () => { throw new Error("storage down") }], ["returns something else", () => ({ version: 1, messages: [{ role: "robot" }] })], ["lost the entry", () => null],
])("G10: a memory that %s costs a restart, never the run", async (_, load) => {
  const f = await fixture(w)
  const runId = await f.start()
  await execute(w, f, runId, { model: scripted(send("a")) })
  await decide(w, f, runId, "approved")
  memory.port.load = async () => load()
  const model = scripted(say())
  expect(await execute(w, f, runId, { model, executeExternalTool: externalTool(() => ok("sent")).handler })).toMatchObject({ outcome: "succeeded" })
  expect(received(model.doGenerateCalls[0]!)).toEqual([["a", { type: "text", value: "sent" }]])
  expect(model.doGenerateCalls[0]!.prompt.map(message => message.role)).toEqual(["system", "user", "assistant", "tool"])
})

it("G10: a storage that refuses the fence or the save does not stop the run", async () => {
  const f = await fixture(w)
  for (const operation of ["fence", "save"] as const) {
    memory = hostMemory()
    memory.port[operation] = async () => { throw new Error("storage down") }
    const runId = await f.start()
    expect(await execute(w, f, runId, { model: scripted(ask(read()), say()) })).toMatchObject({ outcome: "succeeded", steps: 2 })
    expect(memory.log.filter(entry => entry.startsWith("save")).length).toBe(0)
  }
})

it("G10: the save of a superseded attempt is refused by the epoch in the storage", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const arrived = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  memory.holdSave(async () => { memory.holdSave(undefined); arrived.resolve(); await gate.promise })
  const old = execute(w, f, runId, { model: scripted(ask(read("old"))) })
  await arrived.promise
  w.clock.advance(61_000)
  const model = scripted(ask(read("new")), say())
  expect(await execute(w, f, runId, { instance: 1, model })).toMatchObject({ outcome: "succeeded" })
  gate.resolve()
  expect(await old).toMatchObject({ outcome: "failed", steps: 0 })
  expect(JSON.stringify([...memory.entries(runId).values()])).not.toContain('"old"')
  await expectEnded(w, f.org.id, runId, "succeeded", "completed")
})

it.each(["purgeRun", "runDataRetention"] as const)("G10: a save that crosses the seal of %s leaves nothing behind, in both orders", async purge => {
  for (const order of ["save first", "removal first"] as const) {
    memory = hostMemory()
    const f = await fixture(w)
    const runId = await f.start()
    const arrived = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    memory.holdSave(async () => { arrived.resolve(); await gate.promise })
    const running = execute(w, f, runId, { model: scripted(say()) })
    await arrived.promise // declared in Scriptum, still on its way to the storage
    unwrap(await one.cancelRun(f.editor, { runId }))
    if (order === "save first") { gate.resolve(); await running }
    if (purge === "purgeRun") expect(unwrap(await one.purgeRun(f.editor, { runId }))).toMatchObject({ purged: true })
    else {
      w.clock.advance(31 * 86_400_000)
      expect(unwrap(await one.runDataRetention({ organizationId: f.org.id }))).toMatchObject({ purged: 1 })
    }
    if (order === "removal first") { gate.resolve(); await running }
    expect(memory.entries(runId).size, order).toBe(0)
    expect(memory.log.at(-1)).toBe("remove:2")
    expect((await runRow(w, f.org.id, runId)).purgedAt).not.toBeNull()
  }
})

it("G10: once the run is over nothing is saved, and an instance without memory leaves the obligation to one that has it", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const cancelling = scripted(async () => { unwrap(await one.cancelRun(f.editor, { runId })); return say() })
  expect(await execute(w, f, runId, { model: cancelling })).toMatchObject({ outcome: "cancelled", steps: 1 })
  expect(memory.log).toEqual(["fence:1"])
  expect(await required(f, runId)).toBe(false)

  const paused = await f.start()
  await execute(w, f, paused, { model: scripted(send("a")) })
  await decide(w, f, paused, "approved")
  const { createScriptum } = await import("../src/index.ts")
  const { createPostgresStore } = await import("../src/postgres/index.ts")
  const { blocks } = await import("./support/world.ts")
  const without = createScriptum({
    store: createPostgresStore({ pool: w.world.db.pool() }), policy: w.world.policy, blocks, languages: ["en", "pt-BR", "es"], clock: w.clock,
    agents: { enabled: true, models: { describe: async ({ capability }) => w.models.get(capability) ?? null }, tools: { describe: async ({ toolId }) => w.tools.get(toolId) ?? null } },
  })
  const saves = memory.log.length
  expect(await execute(w, f, paused, { scriptum: without, model: scripted(say()) })).toMatchObject({ outcome: "succeeded" })
  expect(memory.log).toHaveLength(saves)
  w.clock.advance(31 * 86_400_000)
  expect(unwrap(await without.runDataRetention({ organizationId: f.org.id }))).toMatchObject({ unavailable: 1 })
  w.clock.advance(61_000)
  expect(unwrap(await one.runDataRetention({ organizationId: f.org.id }))).toMatchObject({ purged: 1 })
  expect(memory.entries(paused).size).toBe(0)
})

it("G10: a delegation revoked before the next attempt delivers neither the approved arguments nor the conversation", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  await execute(w, f, runId, { model: scripted(send("a")) })
  await decide(w, f, runId, "approved")
  await revokeExecution(w, f.org, delegation(f.org))
  const tool = externalTool()
  const model = scripted()
  const before = memory.log.length
  expect(await execute(w, f, runId, { model, executeExternalTool: tool.handler })).toEqual({ outcome: "failed", endReason: "revoked", steps: 0 })
  expect([tool.calls.length, model.doGenerateCalls.length, memory.log.length - before]).toEqual([0, 0, 0])
  await expectEnded(w, f.org.id, runId, "failed", "revoked")
})

/** Paragraphs of what the executor tells the model about earlier attempts. */
const notes = (options: CallOptions) => options.prompt.flatMap(message => message.role === "user" ? message.content : [])
  .flatMap(part => part.type === "text" ? part.text.split("\n\n") : [])

it("item 3: without memory the summary forbids only effects, proposals and refused calls; reads may be repeated and an unfinished call is not listed", async () => {
  const f = await fixture(bare)
  const [service] = bare.services as [Service]
  const runId = await f.start()
  const lookup = externalTool(call => call.toolCallId === "unfinished" ? new Promise((_, reject) => { stop.abort(); reject(new Error("killed")) }) : ok("sent"))
  const stop = new AbortController()
  const first = scripted(
    ask(["p", "propose_revision", { content: content("Primeira", "primeira") }], read("r")),
    options => ask(["sent", named(options, "mcp_crm"), { note: "one" }], ["refused", named(options, "mcp_crm"), { note: "two" }], ["found", named(options, "host_lookup"), { term: "a" }]),
  )
  await execute(bare, f, runId, { model: first, executeExternalTool: lookup.handler })
  for (const item of unwrap(await service.getRun(f.editor, { runId })).approvals) {
    unwrap(await service.decideApproval(f.editor, { approvalId: item.approvalId, decision: item.toolCallId === "sent" ? "approved" : "denied" }))
  }
  // The second attempt runs the approved call and stops in the middle of a lookup.
  const second = scripted(options => ask(["unfinished", named(options, "host_lookup"), { term: "b" }]))
  expect(await execute(bare, f, runId, { model: second, executeExternalTool: lookup.handler, signal: stop.signal })).toMatchObject({ outcome: "cancelled" })
  bare.clock.advance(61_000)
  const third = scripted(say())
  expect(await execute(bare, f, runId, { model: third })).toMatchObject({ outcome: "succeeded" })

  const told = notes(third.doGenerateCalls[0]!)
  const list = (start: string) => JSON.parse(told.find(text => text.startsWith(start))!.split("\n")[1]!)
  const crm = expect.stringMatching(/^mcp_crm/)
  expect(list("Already done")).toEqual({
    calls: [{ tool: "propose_revision", situation: "executed" }, { tool: crm, situation: "executed", status: "ok" }],
    proposals: [{ proposalId: expect.any(String), kind: "revision", state: "pending" }],
  })
  expect(list("Not approved")).toEqual([{ tool: crm, situation: "denied" }])
  expect(told.some(text => text.includes("read again"))).toBe(true)
  expect(told.join()).not.toMatch(/"allowed"|host_lookup|read_task_variant/)
})

it.each([["retry_later", { "retry-after": "120" }], ["a stop during the wait", { "retry-after": "30" }]])("item 4: with memory, %s keeps the output of a tool that this attempt already ran", async (cause, headers) => {
  const f = await fixture(w)
  const runId = await f.start()
  await execute(w, f, runId, { model: scripted(send("a")) })
  await decide(w, f, runId, "approved")
  const tool = externalTool(() => ok("the only copy"))
  const stop = new AbortController()
  const busy = scripted(() => {
    if (cause !== "retry_later") setTimeout(() => stop.abort(), 50)
    throw new APICallError({ message: "busy", url: "https://provider.test", requestBodyValues: {}, statusCode: 429, isRetryable: true, responseHeaders: headers })
  })
  const waiting = await execute(w, f, runId, { model: busy, executeExternalTool: tool.handler, signal: stop.signal })
  expect(waiting).toMatchObject(cause === "retry_later" ? { code: "retry_later" } : { outcome: "cancelled" })
  if (cause === "retry_later") expect((await runRow(w, f.org.id, runId)).leaseExpiresAt).toEqual(waiting.retryAt)
  w.clock.advance(121_000)
  const next = scripted(say())
  expect(await execute(w, f, runId, { instance: 1, model: next, executeExternalTool: tool.handler })).toMatchObject({ outcome: "succeeded" })
  expect(tool.calls).toHaveLength(1)
  expect(received(next.doGenerateCalls[0]!)).toMatchObject([["read-a", { type: "json" }], ["a", { type: "text", value: "the only copy" }]])
})
