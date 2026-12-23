import { afterAll, beforeAll, expect, it } from "vitest"
import {
  budget, createAgentsWorld, events, expectEnded, fixture, footprint, holdBefore, inStore, refusal, runRow, settled, untilBlocked,
  type AgentsWorld, type Fixture, type Service,
} from "./support/agents.ts"
import { content, unwrap } from "./support/world.ts"

let w: AgentsWorld
let one: Service
let two: Service
beforeAll(async () => { w = await createAgentsWorld(); [one, two] = w.services as [Service, Service] })
afterAll(async () => {
  expect(w.world.lockViolations).toEqual([])
  await w?.close()
})

type Open = Awaited<ReturnType<Fixture["open"]>>
const call = (run: Pick<Open, "runId" | "leaseToken">, toolCallId: string, tool: string, args: unknown, stepIndex = 0) =>
  ({ runId: run.runId, leaseToken: run.leaseToken, stepIndex, toolCallId, tool, args })
const settle = (f: Fixture, run: Pick<Open, "runId" | "leaseToken">, stepIndex = 0) =>
  one.settleStep(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex, ...settled })
const lease = (run: Pick<Open, "runId" | "leaseToken">) => ({ runId: run.runId, leaseToken: run.leaseToken })

it("G05: two concurrent claims create one attempt; an expired lease opens the next one and fences the first", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const paused = holdBefore(w, "insertRunAttempt", 0)
  const first = one.claimRun(f.worker, { runId })
  await paused.arrived
  const second = two.claimRun(f.worker, { runId })
  await untilBlocked(w)
  paused.release()
  const { leaseToken, attempt } = unwrap(await first)
  expect(refusal(await second)).toBe("conflict:lease")
  expect(attempt).toBe(1)
  const run = { runId, leaseToken }
  unwrap(await one.reserveStep(f.worker, { ...run, stepIndex: 0, estimatedInputTokens: 100 }))
  unwrap(await one.callRunTool(f.worker, call(run, "effect", "host:lookup", { term: "a" })))
  expect(await runRow(w, f.org.id, runId)).toMatchObject({ currentAttempt: 1, state: "running" })

  w.clock.advance(60_000)
  const next = await f.claim(runId, { instance: 1 })
  expect(next).toMatchObject({ attempt: 2, memoryEpoch: 2, progress: { nextStepIndex: 1, toolCalls: [{ toolCallId: "effect", situation: "allowed" }] } })
  // The superseded attempt cannot renew, reserve, call, record, settle, remember or finish.
  const before = await footprint(w, f.org.id)
  const stale = [
    await one.renewLease(f.worker, run), await one.reserveStep(f.worker, { ...run, stepIndex: 1, estimatedInputTokens: 1 }),
    await one.callRunTool(f.worker, call(run, "more", "host:lookup", { term: "b" })),
    await one.recordToolResult(f.worker, { ...run, toolCallId: "effect", status: "ok", bytes: 1 }), await settle(f, run),
    await one.registerMemoryWrite(f.worker, { ...run, attempt: 1 }), await one.finishRun(f.worker, { ...run, outcome: "succeeded" }),
  ]
  expect(stale.map(refusal)).toEqual(Array(7).fill("conflict:lease"))
  // Nor does the new attempt settle a reservation it does not own.
  expect(refusal(await settle(f, { runId, leaseToken: next.leaseToken }))).toBe("conflict:lease")
  expect(await footprint(w, f.org.id)).toEqual(before)
  // The host charges the orphan at its reserved value, once, without touching the active attempt.
  unwrap(await two.reapRuns({}))
  expect(await budget(w, f.org.id)).toEqual({ settled: 16_100, reserved: 0 })
  expect(await runRow(w, f.org.id, runId)).toMatchObject({ currentAttempt: 2, state: "running" })
  const attempts = await inStore(w, tx => tx.listRunAttempts(f.org.id, runId))
  expect(attempts.map(({ attempt: number, endedAt, endReason }) => [number, endedAt !== null, endReason])).toEqual([[1, true, null], [2, false, null]])
  expect(JSON.stringify(await w.world.db.fresh("SELECT row_to_json(a) AS a, row_to_json(r) AS r FROM scriptum_run_attempts a JOIN scriptum_runs r ON r.id = a.run_id WHERE r.id = $1", [runId])))
    .not.toContain(leaseToken)
  // The effect of the first attempt needs a new decision, with the same idempotency key.
  expect(unwrap(await one.callRunTool(f.worker, call({ runId, leaseToken: next.leaseToken }, "effect", "host:lookup", { term: "a" })))).toMatchObject({ kind: "allowed", idempotencyKey: `${runId}:effect` })
})

it.each([["the worker", 0], ["reapRuns", 1]])("G05: a renewal and reapRuns around the lease expiry serialize when %s locks first", async (_, holder) => {
  const f = await fixture(w)
  const run = await f.open()
  w.clock.advance(59_999)
  const paused = holdBefore(w, "updateRun", holder, run.runId)
  if (holder === 0) {
    const renewing = one.renewLease(f.worker, lease(run))
    await paused.arrived
    // The host already sees the old lease as expired, but must read the row again under the lock.
    w.clock.advance(1)
    const reaping = two.reapRuns({})
    await untilBlocked(w)
    paused.release()
    unwrap(await renewing)
    expect(unwrap(await reaping).runs).toMatchObject({ skipped: expect.any(Number) })
    expect(await runRow(w, f.org.id, run.runId)).toMatchObject({ state: "running", currentAttempt: 1 })
  } else {
    w.clock.advance(1)
    const reaping = two.reapRuns({})
    await paused.arrived
    const renewing = one.renewLease(f.worker, lease(run))
    await untilBlocked(w)
    paused.release()
    unwrap(await reaping)
    expect(refusal(await renewing)).toBe("conflict:lease")
    expect(await runRow(w, f.org.id, run.runId)).toMatchObject({ state: "queued", currentAttempt: 1 })
    expect(await events(w, f.org.id, "run.queued")).toHaveLength(2)
  }
})

it("G05: writes extend the lease by the claimed duration, and the claimed duration is bounded by the run", async () => {
  const f = await fixture(w, { limits: { leaseMs: 30_000 } })
  const runId = await f.start()
  for (const leaseMs of [9_999, 30_001, 60_001, 15_000.5]) expect(refusal(await one.claimRun(f.worker, { runId, leaseMs }))).toBe("invalid_input")
  const { leaseToken } = await f.claim(runId, { leaseMs: 12_000 })
  const run = { runId, leaseToken }
  w.clock.advance(10_000)
  const renewed = unwrap(await one.renewLease(f.worker, run))
  expect(renewed).toEqual({ leaseExpiresAt: new Date(w.clock.current + 12_000), activeTimeRemainingMs: 590_000 })
  w.clock.advance(10_000)
  unwrap(await one.reserveStep(f.worker, { ...run, stepIndex: 0, estimatedInputTokens: 1 }))
  const [row, [attempt]] = [await runRow(w, f.org.id, runId), await inStore(w, tx => tx.listRunAttempts(f.org.id, runId))]
  expect([row.leaseExpiresAt, attempt!.leaseExpiresAt]).toEqual(Array(2).fill(new Date(w.clock.current + 12_000)))
  // An external call is only allowed while its lease lasts, even when allowedSeconds is longer.
  expect(unwrap(await one.callRunTool(f.worker, call(run, "c", "host:lookup", { term: "a" })))).toMatchObject({ validUntil: new Date(w.clock.current + 12_000) })
  w.clock.advance(12_000)
  expect(refusal(await one.renewLease(f.worker, run))).toBe("conflict:lease")
})

it("G05: the last allowed attempt ends the run as attempts_exhausted, from the claim or from reapRuns", async () => {
  for (const path of ["claim", "reap"]) {
    const f = await fixture(w, { limits: { maxAttempts: 2 } })
    const runId = await f.start()
    await f.claim(runId)
    w.clock.advance(61_000)
    await f.claim(runId)
    w.clock.advance(61_000)
    if (path === "claim") expect(refusal(await one.claimRun(f.worker, { runId }))).toBe("conflict:attempts_exhausted")
    else unwrap(await one.reapRuns({}))
    await expectEnded(w, f.org.id, runId, "failed", "attempts_exhausted")
    expect((await runRow(w, f.org.id, runId)).currentAttempt).toBe(2)
  }
})

it("G05: a replayed proposal returns the stored one with its current state, without validating or writing again", async () => {
  const f = await fixture(w, { task: "translation" })
  const run = await f.open()
  const proposing = call(run, "p", "propose_translation", { result: content("Filas IA", "filas-ia") })
  const created = unwrap(await one.callRunTool(f.worker, proposing))
  if (created.kind !== "executed") throw new Error(created.kind)
  const { proposalId } = created
  expect(created.result).toEqual({ proposalId, operationId: expect.any(String), state: "pending", created: true })
  const operationId = (created.result as { operationId: string }).operationId
  // Same operation and proposal as the 0.2 flow, without instructions or skills of the version.
  expect(await inStore(w, tx => tx.getOperation(f.org.id, operationId, false))).toMatchObject({
    generation: `run:${run.runId}/p`, status: "completed", proposalId, sourceRevisionId: f.e1, targetBaseRevisionId: f.p1,
    agent: { version: "1", instructions: "", skills: [], model: "acme/writer-1" },
  })
  expect(unwrap(await one.getProposal(f.editor, { proposalId: proposalId! }))).toMatchObject({ kind: "translation", operationId, sourceRevisionId: f.e1, usage: null, agentVersion: "1" })
  expect((await events(w, f.org.id, "proposal.created")).map(event => event.data)).toEqual([
    { proposalId, operationId, kind: "translation", runId: run.runId, sourceRevisionId: f.e1, targetBaseRevisionId: f.p1, state: "pending" },
  ])
  expect(await events(w, f.org.id, "translation.requested")).toEqual([])

  let before = (await footprint(w, f.org.id))!
  const replay = async () => unwrap(await two.callRunTool(f.worker, proposing))
  const same = (state: string) => ({ kind: "executed", toolCallId: "p", proposalId, result: { proposalId, operationId, state, created: false } })
  expect(await replay()).toEqual(same("pending"))
  expect(refusal(await one.callRunTool(f.worker, { ...proposing, args: { result: content("Other", "other") } }))).toBe("conflict")
  expect(refusal(await one.callRunTool(f.worker, { ...proposing, tool: "read_task_variant" }))).toBe("conflict")
  expect(await footprint(w, f.org.id)).toMatchObject({ proposals: before.proposals, operations: before.operations, events: before.events, calls: before.calls })
  // The source moves: the proposal becomes stale by the usual rule and the replay only reports it.
  unwrap(await one.saveDraft(f.editor, { postId: f.postId, language: "en", expectedRevisionId: f.e1, ...content("Queues 2", "queues") }))
  before = (await footprint(w, f.org.id))!
  expect(await replay()).toEqual(same("stale"))
  expect(await footprint(w, f.org.id)).toMatchObject({ proposals: before.proposals, operations: before.operations, events: before.events })
})

it.each(["source", "target"] as const)("G05/G12: a %s that moved before the proposal answers stale without any write, and may converge later", async moved => {
  const f = await fixture(w, { task: "translation" })
  const run = await f.open()
  const [language, expectedRevisionId] = moved === "source" ? ["en", f.e1] : ["pt-BR", f.p1]
  // The edit commits after the run was authorized and before the proposal takes the post.
  const paused = holdBefore(w, "lockPost", 0)
  const proposing = one.callRunTool(f.worker, call(run, "p", "propose_translation", { result: content("T", "t") }))
  await paused.arrived
  unwrap(await two.saveDraft(f.editor, { postId: f.postId, language, expectedRevisionId, ...content("Moved", "moved") }))
  const before = await footprint(w, f.org.id)
  paused.release()
  expect(refusal(await proposing)).toBe("stale")
  expect(await footprint(w, f.org.id)).toEqual(before)
  // The call left no trace, so the same ID can still be used.
  expect(refusal(await one.callRunTool(f.worker, call(run, "p", "propose_translation", { result: content("T2", "t2") })))).toBe("stale")
})

it("G05: an approved Scriptum call over a base that moved is consumed once as stale", async () => {
  const f = await fixture(w, { autonomy: "supervised" })
  const run = await f.open()
  const args = { content: content("R", "r") }
  const asked = unwrap(await one.callRunTool(f.worker, call(run, "p", "propose_revision", args)))
  if (asked.kind !== "approval_required") throw new Error(asked.kind)
  unwrap(await settle(f, run))
  unwrap(await one.saveDraft(f.editor, { postId: f.postId, language: "pt-BR", expectedRevisionId: f.p1, ...content("Moved", "moved") }))
  unwrap(await one.decideApproval(f.editor, { approvalId: asked.approvalId, decision: "approved" }))
  const next = await f.claim(run.runId)
  expect(next.progress.toolCalls).toEqual([{ toolCallId: "p", tool: "propose_revision", situation: "approved", status: null, bytes: null, stepIndex: 0, argsCanonical: args }])
  const editorial = (await events(w, f.org.id)).length
  const again = call({ runId: run.runId, leaseToken: next.leaseToken }, "p", "propose_revision", args)
  for (let time = 0; time < 2; time++) expect(unwrap(await one.callRunTool(f.worker, again))).toEqual({ kind: "executed", toolCallId: "p", outcome: "stale" })
  expect(refusal(await one.callRunTool(f.worker, { ...again, args: { content: content("Z", "z") } }))).toBe("conflict")
  expect(await inStore(w, tx => tx.listAgentProposalsByRun(f.org.id, run.runId))).toEqual([])
  expect(await events(w, f.org.id)).toHaveLength(editorial)
  w.clock.advance(61_000)
  expect((await f.claim(run.runId)).progress.toolCalls).toEqual([{ toolCallId: "p", tool: "propose_revision", situation: "executed", status: null, bytes: null, stepIndex: 0 }])
})

it("G05: a host call stays allowed with one key until its single result, which survives the end of the run", async () => {
  const f = await fixture(w)
  const run = await f.open()
  const lookup = call(run, "effect", "host:lookup", { term: "a" })
  const first = unwrap(await one.callRunTool(f.worker, lookup))
  expect(first).toEqual({ kind: "allowed", toolCallId: "effect", validUntil: new Date(w.clock.current + 60_000), idempotencyKey: `${run.runId}:effect` })
  expect(unwrap(await two.callRunTool(f.worker, { ...lookup, args: { ...lookup.args as object } }))).toEqual(first)
  expect(await inStore(w, tx => tx.listRunToolCalls(f.org.id, run.runId))).toHaveLength(1)
  const record = { ...lease(run), toolCallId: "effect", status: "ok" as const, bytes: 2_147_483_647 }
  for (const bytes of [-1, 1.5, 2_147_483_648, Number.NaN]) expect(refusal(await one.recordToolResult(f.worker, { ...record, bytes }))).toBe("invalid_input")
  expect(refusal(await one.recordToolResult(f.worker, { ...record, status: "done" as never }))).toBe("invalid_input")
  const recorded = unwrap(await one.recordToolResult(f.worker, record))
  expect(recorded).toEqual({ toolCallId: "effect", status: "ok", bytes: 2_147_483_647, run: { state: "running", endReason: null } })
  expect(refusal(await one.callRunTool(f.worker, lookup))).toBe("conflict")
  unwrap(await one.finishRun(f.worker, { ...lease(run), outcome: "failed", code: "model_error" }))
  const before = await footprint(w, f.org.id)
  expect(unwrap(await two.recordToolResult(f.worker, record))).toEqual({ ...recorded, run: { state: "failed", endReason: "worker_failed" } })
  expect(refusal(await one.recordToolResult(f.worker, { ...record, status: "error" }))).toBe("conflict")
  expect(await footprint(w, f.org.id)).toEqual(before)
  await expect(w.world.db.fresh("UPDATE scriptum_run_tool_calls SET bytes = 1 WHERE run_id = $1", [run.runId])).rejects.toThrow("recorded tool result is immutable")
})

it("G05/item 11: Scriptum tools never take an external result, before or after they run", async () => {
  const f = await fixture(w, { autonomy: "supervised" })
  const run = await f.open()
  unwrap(await one.callRunTool(f.worker, call(run, "read", "read_task_variant", { language: "pt-BR" })))
  unwrap(await one.callRunTool(f.worker, call(run, "propose", "propose_revision", { content: content("R", "r") })))
  const record = (toolCallId: string, leaseToken = run.leaseToken) => one.recordToolResult(f.worker, { runId: run.runId, leaseToken, toolCallId, status: "ok", bytes: 1 })
  const before = await footprint(w, f.org.id)
  for (const id of ["read", "propose", "missing"]) expect(refusal(await record(id))).toBe("conflict:not_allowed")
  expect(await footprint(w, f.org.id)).toEqual(before)
  unwrap(await settle(f, run))
  const [approval] = await inStore(w, tx => tx.listRunApprovals(f.org.id, run.runId))
  unwrap(await one.decideApproval(f.editor, { approvalId: approval!.id, decision: "approved" }))
  const { leaseToken } = await f.claim(run.runId)
  expect(refusal(await record("propose", leaseToken))).toBe("conflict:not_allowed")
  expect((await inStore(w, tx => tx.getRunToolCall(f.org.id, run.runId, "propose")))!.situation).toBe("approved")
})

it("G05/A5: read_task_variant reads the frozen revisions, again and without a new row, and never outside the task", async () => {
  const f = await fixture(w, { task: "translation" })
  const run = await f.open()
  const read = (toolCallId: string, language: string) => call(run, toolCallId, "read_task_variant", { language })
  unwrap(await one.saveDraft(f.editor, { postId: f.postId, language: "en", expectedRevisionId: f.e1, ...content("Newer", "newer") }))
  const source = unwrap(await one.callRunTool(f.worker, read("s", "en")))
  expect(source).toMatchObject({ kind: "executed", result: { language: "en", current: { revisionId: f.e1, state: "draft", content: { title: "Queues" } }, published: null } })
  expect(unwrap(await one.callRunTool(f.worker, read("t", "pt-BR")))).toMatchObject({
    result: { current: { revisionId: f.p1, state: "published" }, published: { revisionId: f.p1, publishedAt: expect.stringMatching(/Z$/), content: { title: "Filas" } } },
  })
  const calls = await inStore(w, tx => tx.listRunToolCalls(f.org.id, run.runId))
  expect(unwrap(await two.callRunTool(f.worker, read("s", "en")))).toEqual(source)
  expect(await inStore(w, tx => tx.listRunToolCalls(f.org.id, run.runId))).toEqual(calls)
  expect(refusal(await one.callRunTool(f.worker, read("x", "es")))).toBe("access_denied")
  expect(await inStore(w, tx => tx.listRunToolCalls(f.org.id, run.runId))).toEqual(calls)
  // Without publication.read the published copy is left out instead of failing.
  for (const principal of [`executor:${f.worker.actor.id}`]) await w.world.policy.revoke(f.org.id, principal, ["publication.read"], ["pt-BR"])
  expect(unwrap(await one.callRunTool(f.worker, read("t", "pt-BR")))).toMatchObject({ result: { current: { revisionId: f.p1 }, published: null } })

  // In a revision task the target is frozen and the other languages follow the current revision.
  const g = await fixture(w)
  const open = await g.open({ task: { readLanguages: ["en", "pt-BR"], baseRevisionId: g.p1 } })
  const { revisionId } = unwrap(await one.saveDraft(g.editor, { postId: g.postId, language: "en", expectedRevisionId: g.e1, ...content("Newer", "newer") }))
  expect(unwrap(await one.callRunTool(g.worker, call(open, "en", "read_task_variant", { language: "en" })))).toMatchObject({ result: { current: { revisionId } } })
})

it("G05: a crash between the proposal and its event persists neither", async () => {
  const f = await fixture(w)
  const run = await f.open()
  const before = await footprint(w, f.org.id)
  w.world.hooks["event.inserted"] = () => { throw Object.assign(new Error("connection lost"), { code: "57P01" }) }
  try { expect(refusal(await one.callRunTool(f.worker, call(run, "p", "propose_revision", { content: content("R", "r") })))).toBe("unavailable") }
  finally { delete w.world.hooks["event.inserted"] }
  expect(await footprint(w, f.org.id)).toEqual(before)
  expect(unwrap(await one.callRunTool(f.worker, call(run, "p", "propose_revision", { content: content("R", "r") })))).toMatchObject({ result: { created: true } })
})

it("G05: every write on a final run answers with its reason and changes nothing", async () => {
  const ends: Record<string, (f: Fixture, run: Open) => Promise<unknown>> = {
    completed: (f, run) => one.finishRun(f.worker, { ...lease(run), outcome: "succeeded" }),
    worker_failed: (f, run) => one.finishRun(f.worker, { ...lease(run), outcome: "failed", code: "invalid_input" }),
    tool_changed: (f, run) => one.finishRun(f.worker, { ...lease(run), outcome: "failed", code: "tool_changed" }),
    cancelled: (f, run) => one.cancelRun(f.editor, { runId: run.runId }),
  }
  for (const [reason, end] of Object.entries(ends)) {
    const f = await fixture(w)
    const run = await f.open()
    unwrap(await one.callRunTool(f.worker, call(run, "effect", "host:lookup", { term: "a" })))
    unwrap(await end(f, run) as never)
    await expectEnded(w, f.org.id, run.runId, reason === "completed" ? "succeeded" : reason === "cancelled" ? "cancelled" : "failed", reason)
    // finishRun charges the open reservation; a cancelled run leaves it to the worker or to reapRuns.
    expect(await budget(w, f.org.id)).toEqual(reason === "cancelled" ? { settled: 0, reserved: 16_100 } : { settled: 16_100, reserved: 0 })
    const before = await footprint(w, f.org.id)
    const refused = [
      await one.claimRun(f.worker, { runId: run.runId }), await one.renewLease(f.worker, lease(run)),
      await one.reserveStep(f.worker, { ...lease(run), stepIndex: 1, estimatedInputTokens: 1 }), await one.callRunTool(f.worker, call(run, "new", "host:lookup", { term: "a" })),
      await one.finishRun(f.worker, { ...lease(run), outcome: "succeeded" }), await one.registerMemoryWrite(f.worker, { ...lease(run), attempt: 1 }),
      await one.recordToolResult(f.worker, { ...lease(run), toolCallId: "effect", status: "ok", bytes: 1 }), await one.cancelRun(f.editor, { runId: run.runId }),
    ]
    expect(refused.map(refusal)).toEqual(Array(refused.length).fill(`conflict:${reason}`))
    expect(await footprint(w, f.org.id)).toEqual(before)
  }
  const f = await fixture(w)
  const run = await f.open()
  expect(refusal(await one.finishRun(f.worker, { ...lease(run), outcome: "succeeded", code: "model_error" }))).toBe("invalid_input")
})
