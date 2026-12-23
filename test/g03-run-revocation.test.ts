import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import type { Context } from "../src/index.ts"
import {
  budget, createAgentsWorld, delegation, delegator, execution, executor, expectEnded, fixture, footprint, holdBefore, inStore, refusal, revokeExecution,
  runRow, settled, terminalEvents, untilBlocked, type AgentsWorld, type Fixture, type Service,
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
const call = (run: Open, toolCallId: string, tool = "host:lookup", args: unknown = { term: "queue" }) =>
  ({ runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, toolCallId, tool, args })
const result = (run: Open, toolCallId: string, bytes = 12) => ({ runId: run.runId, leaseToken: run.leaseToken, toolCallId, status: "ok" as const, bytes })
/** Every worker write that a revoked run refuses, over an open run. */
const writes: Record<string, (service: Service, ctx: Context, run: Open) => Promise<{ ok: boolean }>> = {
  claimRun: (service, ctx, run) => service.claimRun(ctx, { runId: run.runId }),
  renewLease: (service, ctx, run) => service.renewLease(ctx, { runId: run.runId, leaseToken: run.leaseToken }),
  reserveStep: (service, ctx, run) => service.reserveStep(ctx, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 1, estimatedInputTokens: 1 }),
  callRunTool: (service, ctx, run) => service.callRunTool(ctx, call(run, "late")),
  finishRun: (service, ctx, run) => service.finishRun(ctx, { runId: run.runId, leaseToken: run.leaseToken, outcome: "succeeded" }),
  registerMemoryWrite: (service, ctx, run) => service.registerMemoryWrite(ctx, { runId: run.runId, leaseToken: run.leaseToken, attempt: run.attempt }),
}

it.each(Object.keys(writes))("G03: %s after revoking the delegator or the bound delegation answers revoked and ends the run", async name => {
  for (const principal of [delegator, delegation]) {
    const f = await fixture(w)
    const run = await f.open()
    unwrap(await one.callRunTool(f.worker, call(run, "pending", "mcp:crm/send", { note: "hi" })))
    const memory = await inStore(w, tx => tx.getRunMemory(f.org.id, run.runId, false))
    await revokeExecution(w, f.org, principal(f.org))
    expect(refusal(await writes[name]!(two, f.worker, run) as never)).toBe("access_denied:revoked")
    await expectEnded(w, f.org.id, run.runId, "failed", "revoked")
    expect(await inStore(w, tx => tx.listRunToolCalls(f.org.id, run.runId))).toMatchObject([{ toolCallId: "pending", situation: "cancelled" }])
    expect(await inStore(w, tx => tx.getRunMemory(f.org.id, run.runId, false))).toEqual(memory)
    // Authorization still comes before the final state, and the state is not written twice.
    const before = await footprint(w, f.org.id)
    expect(refusal(await writes[name]!(one, f.worker, run) as never)).toBe("access_denied:revoked")
    expect(await footprint(w, f.org.id)).toEqual(before)
  }
})

it("G03: settleStep after a revocation records the real usage and closes the run once; a final run only records", async () => {
  for (const alreadyFinal of [false, true]) {
    const f = await fixture(w)
    const run = await f.open()
    await revokeExecution(w, f.org, delegation(f.org))
    if (alreadyFinal) expect(refusal(await one.renewLease(f.worker, { runId: run.runId, leaseToken: run.leaseToken }))).toBe("access_denied:revoked")
    const settle = { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, ...settled }
    const value = { stepIndex: 0, costMicros: 200, reservedMicros: 16_100, run: { state: "failed", endReason: "revoked" } }
    expect(unwrap(await one.settleStep(f.worker, settle))).toEqual(value)
    await expectEnded(w, f.org.id, run.runId, "failed", "revoked")
    expect(await budget(w, f.org.id)).toEqual({ settled: 200, reserved: 0 })
    const before = await footprint(w, f.org.id)
    expect(unwrap(await two.settleStep(f.worker, settle))).toEqual(value)
    expect(await footprint(w, f.org.id)).toEqual(before)
  }
})

it("G03: a refused caller learns nothing about the run and leaves no trace, even with malformed arguments", async () => {
  const f = await fixture(w)
  const run = await f.open()
  const stranger = `executor-${randomUUID()}`
  const otherDelegation = `delegation-${randomUUID()}`
  // Everything is granted to the other delegation: only the binding of the run refuses it.
  for (const principal of [`executor:${stranger}`, `delegation:${otherDelegation}`]) w.world.policy.grant(f.org.id, principal, execution, ["en", "pt-BR"])
  const outsiders: Record<string, Context> = {
    "unknown executor": { ...f.worker, actor: { id: `x-${randomUUID()}`, kind: "agent" } },
    "another delegation": { ...f.worker, actor: { id: stranger, kind: "agent" }, delegationId: otherDelegation },
    "the same token from another executor": { ...f.worker, actor: { id: stranger, kind: "agent" } },
    "no delegation": { organizationId: f.org.id, actor: f.worker.actor },
    "a human": f.editor,
  }
  const attempt = async () => {
    const before = await footprint(w, f.org.id)
    for (const [who, ctx] of Object.entries(outsiders)) {
      for (const [name, write] of Object.entries(writes)) {
        // The other executor of the same delegation is a legitimate claimer, but the lease is not its own.
        if (who.startsWith("the same token") && name === "claimRun") continue
        const refused = await write(two, ctx, run) as { ok: false; error: object }
        expect(refused, `${who} ${name}`).toMatchObject({ ok: false, error: { code: "access_denied" } })
        expect(refused.error).not.toHaveProperty("reason")
      }
      w.world.telemetry.length = 0
      for (const bad of [{ args: "not an object" }, { args: undefined, inputError: "{" }, { tool: "nope" }]) {
        expect(refusal(await two.callRunTool(ctx, { ...call(run, "x"), ...bad })), who).toBe("access_denied")
      }
      expect(w.world.telemetry).toHaveLength(3)
      for (const event of w.world.telemetry) {
        expect(Object.keys(event).sort()).toEqual(["command", "durationMs", "outcome", "packageVersion", "policyAttempts"])
        expect(event).toMatchObject({ command: "callRunTool", outcome: "access_denied" })
      }
      expect(refusal(await two.settleStep(ctx, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, ...settled })), who).toBe("access_denied")
      expect(refusal(await two.recordToolResult(ctx, result(run, "x"))), who).toBe("access_denied")
    }
    expect(await footprint(w, f.org.id)).toEqual(before)
  }
  await attempt()
  unwrap(await one.renewLease(f.worker, { runId: run.runId, leaseToken: run.leaseToken }))
  unwrap(await one.finishRun(f.worker, { runId: run.runId, leaseToken: run.leaseToken, outcome: "succeeded" }))
  await attempt()
  expect(refusal(await two.claimRun(f.worker, { runId: run.runId }))).toBe("conflict:completed")
})

it("G03: an invented delegation cannot end a run that nobody claimed yet", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  const invented: Context = { ...f.worker, delegationId: `delegation-${randomUUID()}` }
  const before = await footprint(w, f.org.id)
  expect(refusal(await one.claimRun(invented, { runId }))).toBe("access_denied")
  expect(await footprint(w, f.org.id)).toEqual(before)
  expect((await f.claim(runId)).attempt).toBe(1)
})

it("G03: a revocation unrelated to the run makes it decide again and go on", async () => {
  const f = await fixture(w)
  const run = await f.open()
  const paused = holdBefore(w, "lockPolicyVersion", 0)
  const calling = one.callRunTool(f.worker, call(run, "c"))
  await paused.arrived
  await w.world.policy.revoke(f.org.id, "actor:somebody-else", ["run.execute"], ["es"])
  paused.release()
  w.world.telemetry.length = 0
  expect(unwrap(await calling)).toMatchObject({ kind: "allowed" })
  expect(w.world.telemetry).toMatchObject([{ command: "callRunTool", outcome: "ok", policyAttempts: 2 }])
  expect((await runRow(w, f.org.id, run.runId)).state).toBe("running")
})

it("G03: propose_revision and a concurrent revocation serialize in both orders", async () => {
  const propose = (f: Fixture, run: Open) => one.callRunTool(f.worker, call(run, "p", "propose_revision", { content: content("R", "r") }))
  // Revocation first: decided before the write took its locks.
  const first = await fixture(w)
  const early = await first.open()
  const decided = holdBefore(w, "lockPolicyVersion", 0)
  const late = propose(first, early)
  await decided.arrived
  await revokeExecution(w, first.org, delegator(first.org), "revision.propose")
  decided.release()
  expect(refusal(await late)).toBe("access_denied:revoked")
  await expectEnded(w, first.org.id, early.runId, "failed", "revoked")
  expect(await inStore(w, tx => tx.listAgentProposalsByRun(first.org.id, early.runId))).toEqual([])

  // Write first: it holds the version, so the revocation waits and only stops what comes next.
  const second = await fixture(w)
  const held = await second.open()
  const writing = holdBefore(w, "insertAgentProposal", 0)
  const proposing = propose(second, held)
  await writing.arrived
  let revoked = false
  const revoking = revokeExecution(w, second.org, delegator(second.org), "revision.propose").then(() => { revoked = true })
  await untilBlocked(w)
  expect(revoked).toBe(false)
  writing.release()
  expect(unwrap(await proposing)).toMatchObject({ kind: "executed", result: { state: "pending", created: true } })
  await revoking
  expect(refusal(await one.callRunTool(second.worker, call(held, "p2", "propose_revision", { content: content("R2", "r2") })))).toBe("access_denied:revoked")
  expect(await inStore(w, tx => tx.listAgentProposalsByRun(second.org.id, held.runId))).toHaveLength(1)
})

it("G03: an approval decided after the revocation never executes", async () => {
  const f = await fixture(w)
  const run = await f.open()
  const asked = unwrap(await one.callRunTool(f.worker, call(run, "send", "mcp:crm/send", { note: "hi" })))
  if (asked.kind !== "approval_required") throw new Error(asked.kind)
  unwrap(await one.settleStep(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, ...settled }))
  await revokeExecution(w, f.org, delegation(f.org))
  unwrap(await one.decideApproval(f.editor, { approvalId: asked.approvalId, decision: "approved" }))
  expect(refusal(await one.claimRun(f.worker, { runId: run.runId }))).toBe("access_denied:revoked")
  await expectEnded(w, f.org.id, run.runId, "failed", "revoked")
  expect(await inStore(w, tx => tx.listRunAttempts(f.org.id, run.runId))).toHaveLength(1)
})

it("G03/B1: losing one task read stops the claim from handing over an approved call", async () => {
  const f = await fixture(w)
  const run = await f.open()
  const asked = unwrap(await one.callRunTool(f.worker, call(run, "send", "mcp:crm/send", { note: "private" })))
  if (asked.kind !== "approval_required") throw new Error(asked.kind)
  unwrap(await one.settleStep(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, ...settled }))
  unwrap(await one.decideApproval(f.editor, { approvalId: asked.approvalId, decision: "approved" }))
  await revokeExecution(w, f.org, executor(f.org), "revision.read")
  const before = await footprint(w, f.org.id)
  const refused = await one.claimRun(f.worker, { runId: run.runId })
  expect(refusal(refused)).toBe("access_denied")
  expect(JSON.stringify(refused)).not.toContain("private")
  expect(await footprint(w, f.org.id)).toEqual(before)
})

it("G03: a policy version that keeps moving leaves every write without effect", async () => {
  const f = await fixture(w)
  const run = await f.open()
  unwrap(await one.callRunTool(f.worker, call(run, "effect")))
  const before = await footprint(w, f.org.id)
  w.world.hooks.authorized = () => one.advancePolicyVersion(f.org.id).then(() => undefined)
  try {
    const results = [
      ...await Promise.all(Object.values(writes).map(write => write(two, f.worker, run))),
      await two.settleStep(f.worker, { runId: run.runId, leaseToken: run.leaseToken, stepIndex: 0, ...settled }),
      await two.recordToolResult(f.worker, result(run, "effect")),
    ]
    expect(results.map(value => refusal(value as never))).toEqual(Array(results.length).fill("unavailable"))
  } finally { delete w.world.hooks.authorized }
  w.world.policy.failure = new Error("policy down")
  try { expect(refusal(await one.claimRun(f.worker, { runId: run.runId }))).toBe("unavailable") }
  finally { w.world.policy.failure = undefined }
  expect(await footprint(w, f.org.id)).toEqual(before)
})

it("G03/G05: the result of an effect in flight is recorded once around a concurrent revocation, in both orders", async () => {
  for (const order of ["revocation first", "result first"]) {
    const f = await fixture(w)
    const run = await f.open()
    unwrap(await one.callRunTool(f.worker, call(run, "effect")))
    unwrap(await one.callRunTool(f.worker, call(run, "pending", "mcp:crm/send", { note: "x" })))
    if (order === "revocation first") {
      const decided = holdBefore(w, "lockPolicyVersion", 0)
      const recording = one.recordToolResult(f.worker, result(run, "effect"))
      await decided.arrived
      await revokeExecution(w, f.org, delegation(f.org))
      decided.release()
      expect(unwrap(await recording)).toEqual({ toolCallId: "effect", status: "ok", bytes: 12, run: { state: "failed", endReason: "revoked" } })
      await expectEnded(w, f.org.id, run.runId, "failed", "revoked")
    } else {
      const writing = holdBefore(w, "updateRunToolCall", 0)
      const recording = one.recordToolResult(f.worker, result(run, "effect"))
      await writing.arrived
      const revoking = revokeExecution(w, f.org, delegation(f.org))
      await untilBlocked(w)
      writing.release()
      expect(unwrap(await recording)).toMatchObject({ run: { state: "running", endReason: null } })
      await revoking
      expect(await terminalEvents(w, f.org.id, run.runId)).toEqual([])
    }
    // Confirmed result under a revoked delegation: denied before any state, identical or not, and nothing changes.
    const before = await footprint(w, f.org.id)
    for (const bytes of [12, 13]) expect(refusal(await one.recordToolResult(f.worker, result(run, "effect", bytes)))).toBe("access_denied:revoked")
    expect(await footprint(w, f.org.id)).toEqual(before)
  }
})

it("G03/G05: outside the in-flight window a revoked delegation is denied before lease and final state", async () => {
  const f = await fixture(w)
  const expired = await f.open()
  const final = await f.open()
  for (const run of [expired, final]) unwrap(await one.callRunTool(f.worker, call(run, "effect")))
  unwrap(await one.cancelRun(f.editor, { runId: final.runId }))
  w.clock.advance(61_000)
  expect(refusal(await one.recordToolResult(f.worker, result(expired, "effect")))).toBe("conflict:lease")
  expect(refusal(await one.recordToolResult(f.worker, result(final, "effect")))).toBe("conflict:cancelled")
  await revokeExecution(w, f.org, delegation(f.org))
  const before = await footprint(w, f.org.id)
  for (const run of [expired, final]) {
    expect(refusal(await one.recordToolResult(f.worker, result(run, "effect")))).toBe("access_denied:revoked")
    // Eligibility is decided before the delegator's policy.
    expect(refusal(await one.recordToolResult(f.worker, result(run, "never-called")))).toBe("conflict:not_allowed")
  }
  // A denied executor comes first of all.
  await revokeExecution(w, f.org, executor(f.org))
  expect(refusal(await one.recordToolResult(f.worker, result(final, "never-called")))).toBe("access_denied")
  expect(await footprint(w, f.org.id)).toEqual(before)
})
