import { afterAll, beforeAll, expect, it } from "vitest"
import {
  createAgentsWorld, expectEnded, fixture, footprint, inStore, refusal, settled, unitModel, type AgentsWorld, type Fixture, type Service,
} from "./support/agents.ts"
import { content, unwrap } from "./support/world.ts"

let w: AgentsWorld
let service: Service
beforeAll(async () => { w = await createAgentsWorld({ instances: 1, limits: { maxSteps: 10 } }); service = w.services[0]! })
afterAll(async () => {
  expect(w.world.lockViolations).toEqual([])
  await w?.close()
})

type Open = Awaited<ReturnType<Fixture["open"]>>
const lease = (run: Open) => ({ runId: run.runId, leaseToken: run.leaseToken })
const call = (run: Open, toolCallId: string, tool: string, args: unknown) => ({ ...lease(run), stepIndex: 0, toolCallId, tool, args })

it("G08: passing maxSteps or maxToolCalls ends the run once, without a reservation or a call", async () => {
  const f = await fixture(w, { limits: { maxSteps: 1, maxToolCalls: 2 } })
  const steps = await f.open()
  // Index 5 is not the next step: a worker bug must not end the run.
  expect(refusal(await service.reserveStep(f.worker, { ...lease(steps), stepIndex: 5, estimatedInputTokens: 1 }))).toBe("conflict")
  unwrap(await service.settleStep(f.worker, { ...lease(steps), stepIndex: 0, ...settled }))
  // A tool call always belongs to a model call that is still open.
  for (const stepIndex of [0, 1]) {
    expect(refusal(await service.callRunTool(f.worker, { ...call(steps, "loose", "host:lookup", { term: "a" }), stepIndex }))).toBe("conflict")
  }
  expect(refusal(await service.reserveStep(f.worker, { ...lease(steps), stepIndex: 1, estimatedInputTokens: 1 }))).toBe("conflict:step_limit")
  await expectEnded(w, f.org.id, steps.runId, "failed", "step_limit")
  expect(await inStore(w, tx => tx.listRunSteps(f.org.id, steps.runId))).toHaveLength(1)

  const calls = await f.open()
  unwrap(await service.callRunTool(f.worker, call(calls, "a", "mcp:crm/send", { note: "x" })))
  expect(refusal(await service.callRunTool(f.worker, call(calls, "b", "host:lookup", {})))).toBe("invalid_input")
  // Repeating a registered call is free.
  unwrap(await service.callRunTool(f.worker, call(calls, "a", "mcp:crm/send", { note: "x" })))
  expect(refusal(await service.callRunTool(f.worker, call(calls, "c", "host:lookup", { term: "a" })))).toBe("conflict:tool_call_limit")
  await expectEnded(w, f.org.id, calls.runId, "failed", "tool_call_limit")
  expect((await inStore(w, tx => tx.listRunToolCalls(f.org.id, calls.runId))).map(row => row.toolCallId)).toEqual(["a", "b"])
  const before = await footprint(w, f.org.id)
  expect(refusal(await service.reserveStep(f.worker, { ...lease(calls), stepIndex: 1, estimatedInputTokens: 1 }))).toBe("conflict:tool_call_limit")
  expect(await footprint(w, f.org.id)).toEqual(before)
})

const guarded: Record<string, (f: Fixture, run: Open) => Promise<unknown>> = {
  renewLease: (f, run) => service.renewLease(f.worker, lease(run)),
  reserveStep: (f, run) => service.reserveStep(f.worker, { ...lease(run), stepIndex: 1, estimatedInputTokens: 1 }),
  callRunTool: (f, run) => service.callRunTool(f.worker, call(run, "c", "host:lookup", { term: "a" })),
  finishRun: (f, run) => service.finishRun(f.worker, { ...lease(run), outcome: "succeeded" }),
  registerMemoryWrite: (f, run) => service.registerMemoryWrite(f.worker, { ...lease(run), attempt: 1 }),
}
it.each(Object.keys(guarded))("G08: %s past the active time or the global age ends the run instead of renewing", async name => {
  for (const [reason, limits] of [["deadline", { timeoutMs: 30_000 }], ["max_age", { timeoutMs: 30_000, approvalMs: 60_000, maxRunAgeMs: 60_000 }]] as const) {
    const f = await fixture(w, { limits: { ...limits, leaseMs: 60_000 } })
    const runId = await f.start()
    if (reason === "max_age") w.clock.advance(40_000)
    const { leaseToken, attempt, ...claim } = await f.claim(runId)
    const run = { runId, leaseToken, attempt, claim: { leaseToken, attempt, ...claim } }
    w.clock.advance(reason === "max_age" ? 20_000 : 29_999)
    if (reason === "deadline") {
      unwrap(await service.renewLease(f.worker, lease(run)))
      w.clock.advance(1)
    }
    expect(refusal(await guarded[name]!(f, run) as never)).toBe(`conflict:${reason}`)
    await expectEnded(w, f.org.id, runId, "failed", reason)
  }
})

it("G08: results that arrive past the deadline are recorded and close the run", async () => {
  const f = await fixture(w, { limits: { timeoutMs: 30_000 } })
  for (const name of ["settle", "result"]) {
    const run = await f.open()
    unwrap(await service.callRunTool(f.worker, call(run, "c", "host:lookup", { term: "a" })))
    w.clock.advance(30_000)
    const done = name === "settle" ? await service.settleStep(f.worker, { ...lease(run), stepIndex: 0, ...settled })
      : await service.recordToolResult(f.worker, { ...lease(run), toolCallId: "c", status: "ok", bytes: 1 })
    expect(unwrap(done as never)).toMatchObject({ run: { state: "failed", endReason: "deadline" } })
    await expectEnded(w, f.org.id, run.runId, "failed", "deadline")
  }
})

it("G08: a provider error settles the step and fails the run", async () => {
  const f = await fixture(w)
  const run = await f.open()
  expect(unwrap(await service.settleStep(f.worker, { ...lease(run), stepIndex: 0, usage: null, durationMs: 1, finishReason: "error" })))
    .toEqual({ stepIndex: 0, costMicros: 16_100, reservedMicros: 16_100, run: { state: "failed", endReason: "worker_failed" } })
  await expectEnded(w, f.org.id, run.runId, "failed", "worker_failed")
})

it("G08: editorial payloads follow the editorial limits and external arguments the 16 KiB cap", async () => {
  const f = await fixture(w)
  const run = await f.open()
  const open = await inStore(w, tx => tx.listAgentProposalsByRun(f.org.id, run.runId))
  expect(open).toEqual([])
  expect(refusal(await service.callRunTool(f.worker, call(run, "big", "propose_revision", { content: content("B", "b", "x".repeat(600_000)) })))).toBe("invalid_input")
  expect(refusal(await service.callRunTool(f.worker, call(run, "blocks", "propose_revision", { content: { ...content("B", "b"), document: { type: "doc", blocks: [{ type: "html" }] } } })))).toBe("invalid_input")
  expect(refusal(await service.callRunTool(f.worker, call(run, "nul", "propose_revision", { content: content("B", "b", "a\0b") })))).toBe("invalid_input")
  expect(refusal(await service.callRunTool(f.worker, call(run, "external", "mcp:crm/send", { note: "x".repeat(16_384) })))).toBe("invalid_input")
  unwrap(await service.callRunTool(f.worker, call(run, "fits", "mcp:crm/send", { note: "x".repeat(16_000) })))
  expect(await inStore(w, tx => tx.listAgentProposalsByRun(f.org.id, run.runId))).toEqual([])
  expect(refusal(await service.startRun(f.editor, {
    agentId: f.agentId, intentId: "big", task: { kind: "revision", postId: f.postId, targetLanguage: "pt-BR", baseRevisionId: f.p1, input: { brief: "x".repeat(17_000) } },
  }))).toBe("invalid_input")
})

it("G12: unregistered media and inactive terms are refused before the proposal, in the transaction that would create it", async () => {
  const f = await fixture(w)
  const run = await f.open()
  const { termId } = unwrap(await service.createTerm(f.editor, { kind: "tag", language: "pt-BR", name: "Filas", slug: "filas" }))
  const { termId: archived } = unwrap(await service.createTerm(f.editor, { kind: "tag", language: "pt-BR", name: "Velha", slug: "velha" }))
  unwrap(await service.archiveTerm(f.editor, { termId: archived }))
  const events = (await footprint(w, f.org.id))!.events
  const propose = (id: string, change: object) => service.callRunTool(f.worker, call(run, id, "propose_revision", { content: { ...content("R", "r"), ...change } }))
  expect(refusal(await propose("term", { terms: { categories: [], tags: [archived] } }))).toBe("invalid_input")
  expect(refusal(await propose("media", { seo: { noindex: false, imageMediaKey: "img/missing" } }))).toBe("invalid_input")
  expect((await footprint(w, f.org.id))!).toMatchObject({ events, proposals: null })
  expect(await inStore(w, tx => tx.listRunToolCalls(f.org.id, run.runId))).toMatchObject([{ situation: "invalid_input" }, { situation: "invalid_input" }])
  unwrap(await propose("ok", { terms: { categories: [], tags: [termId] } }))
  // A replay does not validate the term again.
  unwrap(await service.archiveTerm(f.editor, { termId }))
  expect(unwrap(await propose("ok", { terms: { categories: [], tags: [termId] } }))).toMatchObject({ result: { created: false } })
})

it("G08/G16: limits narrow from instance to version to run, and the model caps the output of each step", async () => {
  const f = await fixture(w, { limits: { maxSteps: 4, maxOutputTokens: 2_000 } })
  const version = unwrap(await service.getAgentVersion(f.editor, { agentVersionId: f.agentVersionId }))
  expect(version.limits).toMatchObject({ maxSteps: 4, maxOutputTokens: 2_000, maxAttempts: 5 })
  expect(refusal(await service.startRun(f.editor, { agentId: f.agentId, intentId: "wide", limits: { maxSteps: 5 }, task: { kind: "revision", postId: f.postId, targetLanguage: "pt-BR", baseRevisionId: f.p1 } }))).toBe("invalid_input")
  for (const key of ["retentionDays", "pageSize", "maxTokensPerStep", "maxPriceMicrosPerMillion", "scheduleMinIntervalMinutes"]) {
    expect(refusal(await service.startRun(f.editor, { agentId: f.agentId, intentId: key, limits: { [key]: 1 }, task: { kind: "revision", postId: f.postId, targetLanguage: "pt-BR", baseRevisionId: f.p1 } })), key).toBe("invalid_input")
  }
  const { claim, runId, leaseToken } = await f.open({ limits: { maxSteps: 3 } })
  expect(claim.snapshot).toEqual({
    runId, attempt: 1, memoryEpoch: 1, model: unitModel, fixedTools: ["read_task_variant", "propose_revision", "propose_translation"],
    task: { kind: "revision", postId: f.postId, targetLanguage: "pt-BR", baseRevisionId: f.p1 }, toolDescriptors: [expect.objectContaining({ toolId: "host:lookup" }), expect.objectContaining({ toolId: "mcp:crm/send", server: "crm" })],
    limits: { maxSteps: 3, maxOutputTokens: 2_000, maxCostMicros: 1_000_000, maxToolCalls: 50, maxAttempts: 5, timeoutMs: 600_000, maxRunAgeMs: 1_209_600_000 },
  })
  expect((await inStore(w, tx => tx.getRunStep(f.org.id, runId, 0)))!.grantedMaxOutputTokens).toBe(2_000)
  expect(leaseToken).toMatch(/^[\w-]{43}$/)

  w.models.set("quality", { ...unitModel, maxOutputTokens: 512 })
  try {
    const small = await fixture(w)
    const run = await small.open()
    expect((await inStore(w, tx => tx.getRunStep(small.org.id, run.runId, 0)))!.grantedMaxOutputTokens).toBe(512)
  } finally { w.models.set("quality", unitModel) }
})
