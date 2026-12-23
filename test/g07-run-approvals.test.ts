import { afterAll, beforeAll, expect, it } from "vitest"
import {
  createAgentsWorld, events, expectEnded, fixture, footprint, holdBefore, inStore, refusal, runRow, settled, untilBlocked,
  type AgentsWorld, type Fixture, type Service,
} from "./support/agents.ts"
import { content, unwrap } from "./support/world.ts"

let w: AgentsWorld
let one: Service
let two: Service
beforeAll(async () => { w = await createAgentsWorld({ agents: { requireApproval: { tools: ["host:guarded"] } } }); [one, two] = w.services as [Service, Service] })
afterAll(async () => {
  expect(w.world.lockViolations).toEqual([])
  await w?.close()
})

type Lease = { runId: string; leaseToken: string }
const send = (run: Lease, toolCallId: string, note = "hi") =>
  ({ runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, toolCallId, tool: "mcp:crm/send", args: { note } })
async function ask(f: Fixture, run: Lease, toolCallId: string) {
  const asked = unwrap(await one.callRunTool(f.worker, send(run, toolCallId)))
  if (asked.kind !== "approval_required") throw new Error(asked.kind)
  return asked.approvalId
}
const settle = (f: Fixture, run: Lease, service = one) => service.settleStep(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, ...settled })
const approvals = async (f: Fixture, runId: string) => unwrap(await one.getRun(f.editor, { runId })).approvals

it("G07: an external call waits for a human, is actionable only after the step settles, and runs once with the approved arguments", async () => {
  const f = await fixture(w)
  const run = await f.open()
  const approvalId = await ask(f, run, "c")
  // Asking again consumes nothing and creates no second approval.
  expect(await ask(f, run, "c")).toBe(approvalId)
  expect((await runRow(w, f.org.id, run.runId)).state).toBe("running")
  expect(await approvals(f, run.runId)).toMatchObject([{ approvalId, state: "pending", actionable: false, effect: "external", arguments: { note: "hi" } }])
  const before = await footprint(w, f.org.id)
  expect(refusal(await one.decideApproval(f.editor, { approvalId, decision: "approved" }))).toBe("conflict:not_awaiting_approval")
  expect(refusal(await one.decideApproval(f.worker, { approvalId, decision: "approved" }))).toBe("access_denied")
  expect(await footprint(w, f.org.id)).toEqual(before)

  expect(unwrap(await settle(f, run))).toMatchObject({ costMicros: 200, run: { state: "awaiting_approval", endReason: null } })
  expect(await runRow(w, f.org.id, run.runId)).toMatchObject({ leaseHash: null, leaseExpiresAt: null, activeSince: null })
  expect(await events(w, f.org.id, "run.awaiting_approval")).toHaveLength(1)
  expect(refusal(await one.claimRun(f.worker, { runId: run.runId }))).toBe("conflict:awaiting_approval")
  expect(refusal(await one.renewLease(f.worker, { runId: run.runId, leaseToken: run.leaseToken }))).toBe("conflict:lease")
  // Waiting does not spend active time: well past timeoutMs the approved run still goes on.
  w.clock.advance(3_600_000)
  expect(await approvals(f, run.runId)).toMatchObject([{ actionable: true }])
  expect(unwrap(await one.decideApproval(f.editor, { approvalId, decision: "approved" }))).toEqual({ approvalId, state: "approved" })
  expect(await events(w, f.org.id, "run.queued")).toHaveLength(2)

  const next = await f.claim(run.runId, { instance: 1 })
  expect(next).toMatchObject({ attempt: 2, activeTimeRemainingMs: 600_000 })
  expect(next.progress).toEqual({
    nextStepIndex: 1, lastSettledStepIndex: 0, usage: { inputTokens: 100, outputTokens: 50 }, costMicros: 200, proposals: [], denied: [], expired: [],
    toolCalls: [{ toolCallId: "c", tool: "mcp:crm/send", situation: "approved", status: null, bytes: null, stepIndex: 0, argsCanonical: { note: "hi" } }],
  })
  const resumed = { runId: run.runId, leaseToken: next.leaseToken }
  expect(refusal(await one.callRunTool(f.worker, send(resumed, "c", "tampered")))).toBe("conflict")
  const allowed = { kind: "allowed", toolCallId: "c", idempotencyKey: `${run.runId}:c`, validUntil: expect.any(Date) }
  expect(unwrap(await one.callRunTool(f.worker, send(resumed, "c")))).toEqual(allowed)
  // The worker dies after the effect: the next attempt gets the same call back, still without a new approval.
  w.clock.advance(61_000)
  const third = await f.claim(run.runId)
  expect(third.progress.toolCalls).toMatchObject([{ situation: "approved", argsCanonical: { note: "hi" } }])
  const last = { runId: run.runId, leaseToken: third.leaseToken }
  expect(unwrap(await one.callRunTool(f.worker, send(last, "c")))).toEqual(allowed)
  unwrap(await one.recordToolResult(f.worker, { ...last, toolCallId: "c", status: "ok", bytes: 3 }))
  expect(refusal(await one.callRunTool(f.worker, send(last, "c")))).toBe("conflict")
  expect(await approvals(f, run.runId)).toMatchObject([{ state: "approved" }])
  w.clock.advance(61_000)
  expect((await f.claim(run.runId)).progress.toolCalls).toEqual([{ toolCallId: "c", tool: "mcp:crm/send", situation: "executed", status: "ok", bytes: 3, stepIndex: 0 }])
})

it.each([["settleStep", 0], ["decideApproval", 1]])("G07: settling and deciding serialize on the run when %s locks first", async (_, holder) => {
  const f = await fixture(w)
  const run = await f.open()
  const approvalId = await ask(f, run, "c")
  // decideApproval looks the approval up without a lock first; `true` picks the read it makes holding the run.
  const paused = holder === 0 ? holdBefore(w, "settleRunStep", 0) : holdBefore(w, "getApproval", 1, true)
  const decide = () => two.decideApproval(f.editor, { approvalId, decision: "denied" })
  const [first, second] = holder === 0 ? [() => settle(f, run), decide] : [decide, () => settle(f, run)]
  const leading = first()
  await paused.arrived
  const waiting = second()
  await untilBlocked(w)
  paused.release()
  const [settling, decision] = holder === 0 ? [await leading, await waiting] : [await waiting, await leading]
  expect(unwrap(settling as never)).toMatchObject({ run: { state: "awaiting_approval" } })
  if (holder === 0) {
    expect(unwrap(decision as never)).toEqual({ approvalId, state: "denied" })
    expect((await runRow(w, f.org.id, run.runId)).state).toBe("queued")
  } else {
    expect(refusal(decision as never)).toBe("conflict:not_awaiting_approval")
    expect(await approvals(f, run.runId)).toMatchObject([{ state: "pending", actionable: true }])
  }
})

it("G07: two people deciding the same approval leave one decision and queue the run once", async () => {
  const f = await fixture(w)
  const run = await f.open()
  const approvalId = await ask(f, run, "c")
  unwrap(await settle(f, run))
  const paused = holdBefore(w, "decideApproval", 0)
  const approving = one.decideApproval(f.editor, { approvalId, decision: "approved" })
  await paused.arrived
  const denying = two.decideApproval(f.editor, { approvalId, decision: "denied" })
  await untilBlocked(w)
  paused.release()
  expect(unwrap(await approving).state).toBe("approved")
  expect(refusal(await denying)).toBe("conflict")
  expect(await approvals(f, run.runId)).toMatchObject([{ state: "approved" }])
  expect(await events(w, f.org.id, "approval.decided")).toHaveLength(1)
  expect(await events(w, f.org.id, "run.queued")).toHaveLength(2)
})

it("G07: an approval past its deadline cannot be decided even before reapRuns expires it", async () => {
  const f = await fixture(w, { limits: { approvalMs: 60_000 } })
  const run = await f.open()
  const approvalId = await ask(f, run, "c")
  unwrap(await settle(f, run))
  w.clock.advance(60_000)
  const before = await footprint(w, f.org.id)
  for (const decision of ["approved", "denied"] as const) {
    const refused = await one.decideApproval(f.editor, { approvalId, decision })
    expect(refusal(refused)).toBe("conflict")
  }
  expect(await footprint(w, f.org.id)).toEqual(before)
  expect(await approvals(f, run.runId)).toMatchObject([{ state: "pending", actionable: false }])
  unwrap(await one.reapRuns({}))
  const next = await f.claim(run.runId)
  expect(next.progress).toMatchObject({ expired: [{ toolCallId: "c", reason: "expired" }], toolCalls: [{ situation: "expired" }] })
  expect(unwrap(await one.callRunTool(f.worker, send({ runId: run.runId, leaseToken: next.leaseToken }, "c")))).toEqual({ kind: "denied", reason: "expired" })
})

it("G07: every return from an approval spends one attempt", async () => {
  const f = await fixture(w, { limits: { maxAttempts: 2 } })
  const run = await f.open()
  const first = await ask(f, run, "a")
  unwrap(await settle(f, run))
  unwrap(await one.decideApproval(f.editor, { approvalId: first, decision: "approved" }))
  const { leaseToken, attempt } = await f.claim(run.runId)
  expect(attempt).toBe(2)
  const lease = { runId: run.runId, leaseToken }
  unwrap(await one.reserveStep(f.worker, { ...lease, stepIndex: 1, estimatedInputTokens: 1 }))
  const asked = unwrap(await one.callRunTool(f.worker, { ...send(lease, "b"), stepIndex: 1 }))
  unwrap(await one.settleStep(f.worker, { ...lease, stepIndex: 1, ...settled }))
  unwrap(await one.decideApproval(f.editor, { approvalId: asked.kind === "approval_required" ? asked.approvalId : "", decision: "approved" }))
  expect(refusal(await one.claimRun(f.worker, { runId: run.runId }))).toBe("conflict:attempts_exhausted")
  await expectEnded(w, f.org.id, run.runId, "failed", "attempts_exhausted")
})

it("G07: parallel calls are decided one by one; only the last decision or expiry queues the run, once", async () => {
  const f = await fixture(w)
  const run = await f.open()
  unwrap(await one.callRunTool(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, toolCallId: "free", tool: "host:lookup", args: { term: "a" } }))
  const [yes, no] = [await ask(f, run, "yes"), await ask(f, run, "no")]
  await ask(f, run, "late")
  // A new model call must wait for the step to settle, where the pending approvals stop the run.
  expect(refusal(await one.reserveStep(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 1, estimatedInputTokens: 1 }))).toBe("conflict")
  unwrap(await settle(f, run))
  unwrap(await one.decideApproval(f.editor, { approvalId: yes, decision: "approved" }))
  unwrap(await one.decideApproval(f.editor, { approvalId: no, decision: "denied" }))
  expect(refusal(await one.decideApproval(f.editor, { approvalId: no, decision: "approved" }))).toBe("conflict")
  expect((await runRow(w, f.org.id, run.runId)).state).toBe("awaiting_approval")
  expect(refusal(await one.claimRun(f.worker, { runId: run.runId }))).toBe("conflict:awaiting_approval")
  w.clock.advance(604_800_000)
  unwrap(await one.reapRuns({}))
  unwrap(await two.reapRuns({}))
  expect(await events(w, f.org.id, "approval.expired")).toHaveLength(1)
  expect(await events(w, f.org.id, "run.queued")).toHaveLength(2)
  const next = await f.claim(run.runId)
  expect(next.progress).toMatchObject({
    denied: [{ toolCallId: "no", reason: "denied" }], expired: [{ toolCallId: "late", reason: "expired" }],
    toolCalls: [{ toolCallId: "free", situation: "allowed" }, { toolCallId: "late", situation: "expired" }, { toolCallId: "no", situation: "denied" }, { toolCallId: "yes", situation: "approved" }],
  })
  expect(JSON.stringify(next.progress.toolCalls.filter(call => call.situation !== "approved"))).not.toContain("note")

  // A refused call answers the model the same way every time, before looking at the arguments, and costs nothing.
  const resumed = { runId: run.runId, leaseToken: next.leaseToken }
  const before = await footprint(w, f.org.id)
  for (const [id, reason] of [["no", "denied"], ["late", "expired"]] as const) {
    for (const change of [{}, { args: {} }, { args: { note: 1 } }, { args: { note: "x", extra: 1 } }, { args: undefined, inputError: "{" }]) {
      expect(unwrap(await one.callRunTool(f.worker, { ...send(resumed, id), ...change }))).toEqual({ kind: "denied", reason })
    }
    expect(refusal(await one.recordToolResult(f.worker, { ...resumed, toolCallId: id, status: "ok", bytes: 1 }))).toBe("conflict:not_allowed")
  }
  expect(await footprint(w, f.org.id)).toEqual(before)
  w.clock.advance(61_000)
  expect((await f.claim(run.runId)).progress).toMatchObject({ denied: [{ toolCallId: "no" }], expired: [{ toolCallId: "late" }] })
})

it("G07: after a lost lease reapRuns makes the single transition, and the approved call is consumed by the next attempt", async () => {
  const f = await fixture(w)
  const run = await f.open()
  const approvalId = await ask(f, run, "c")
  w.clock.advance(61_000)
  // The old attempt can neither settle nor move the run; a claim cannot jump over the pending approval.
  expect(refusal(await settle(f, run))).toBe("conflict:lease")
  expect(refusal(await one.claimRun(f.worker, { runId: run.runId }))).toBe("conflict:awaiting_approval")
  await Promise.all([one.reapRuns({}), two.reapRuns({})])
  expect(await runRow(w, f.org.id, run.runId)).toMatchObject({ state: "awaiting_approval", currentAttempt: 1, activeMs: 60_000 })
  expect(await events(w, f.org.id, "run.awaiting_approval")).toHaveLength(1)
  expect(unwrap(await one.getRun(f.editor, { runId: run.runId })).steps).toMatchObject([{ costMicros: 16_100, usage: null }])
  unwrap(await one.decideApproval(f.editor, { approvalId, decision: "approved" }))
  const next = await f.claim(run.runId)
  expect(next.progress).toMatchObject({ nextStepIndex: 1, toolCalls: [{ situation: "approved", stepIndex: 0 }] })
  expect(unwrap(await one.callRunTool(f.worker, send({ runId: run.runId, leaseToken: next.leaseToken }, "c")))).toMatchObject({ kind: "allowed" })
})

it("G07/G16: supervised proposals are born after approval; a listed read tool asks too, others do not", async () => {
  w.tools.set("host:guarded", { ...w.tools.get("host:lookup")!, toolId: "host:guarded" })
  const f = await fixture(w, { autonomy: "supervised", tools: ["read_task_variant", "propose_revision", "host:lookup", "host:guarded"] })
  const run = await f.open()
  const call = (toolCallId: string, tool: string, args: unknown, leaseToken = run.leaseToken) => one.callRunTool(f.worker, { runId: run.runId, leaseToken, stepIndex: 0, toolCallId, tool, args })
  expect(unwrap(await call("read", "read_task_variant", { language: "pt-BR" }))).toMatchObject({ kind: "executed" })
  expect(unwrap(await call("lookup", "host:lookup", { term: "a" }))).toMatchObject({ kind: "allowed" })
  expect(unwrap(await call("guarded", "host:guarded", { term: "a" }))).toMatchObject({ kind: "approval_required" })
  // Approvals keep editorial payloads above the external cap.
  const args = { content: content("Longo", "longo", "y".repeat(30_000)) }
  expect(unwrap(await call("propose", "propose_revision", args))).toMatchObject({ kind: "approval_required" })
  expect(await inStore(w, tx => tx.listAgentProposalsByRun(f.org.id, run.runId))).toEqual([])
  unwrap(await settle(f, run))
  for (const approval of await approvals(f, run.runId)) {
    if (approval.tool === "propose_revision") expect(approval).toMatchObject({ effect: "propose", arguments: args })
    unwrap(await one.decideApproval(f.editor, { approvalId: approval.approvalId, decision: "approved" }))
  }
  const { leaseToken } = await f.claim(run.runId)
  const first = unwrap(await call("propose", "propose_revision", args, leaseToken))
  expect(first).toMatchObject({ kind: "executed", result: { created: true, state: "pending" } })
  expect(unwrap(await call("propose", "propose_revision", args, leaseToken))).toMatchObject({ kind: "executed", result: { created: false } })
  expect(await inStore(w, tx => tx.listAgentProposalsByRun(f.org.id, run.runId))).toHaveLength(1)
  unwrap(await one.finishRun(f.worker, { runId: run.runId, leaseToken, outcome: "succeeded" }))
  await expectEnded(w, f.org.id, run.runId, "succeeded", "completed")
})
