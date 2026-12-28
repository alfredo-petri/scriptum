import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, expect, it } from "vitest"
import { AGENTS_STORE, createScriptum, type AgentsStore, type AgentsStoreTransaction, type Context, type Store } from "../src/index.ts"
import { createPostgresStore } from "../src/postgres/index.ts"
import {
  budget, createAgentsWorld, delegation, delegator, events, execution, executor, expectEnded, fixture, footprint, holdBefore, inStore, refusal, revokeExecution,
  runRow, settled, terminalEvents, untilBlocked, type AgentsWorld, type Fixture, type Service,
} from "./support/agents.ts"
import { blocks, content, unwrap, type Organization } from "./support/world.ts"

/** Spec 004, E8: results of external calls that arrive after the run ended as `revoked`, and the proof that they need. */
let w: AgentsWorld
let one: Service
let two: Service
beforeAll(async () => { w = await createAgentsWorld(); [one, two] = w.services as [Service, Service] })
afterAll(async () => {
  expect(w.world.lockViolations).toEqual([])
  await w?.close()
})

interface Lease { runId: string; leaseToken: string }
const leaseOf = ({ runId, leaseToken }: Lease): Lease => ({ runId, leaseToken })
const lookup = (run: Lease, toolCallId: string, stepIndex = 0) => ({ ...leaseOf(run), stepIndex, toolCallId, tool: "host:lookup", args: { term: "queue" } })
const send = (run: Lease, toolCallId: string, stepIndex = 0) => ({ ...leaseOf(run), stepIndex, toolCallId, tool: "mcp:crm/send", args: { note: toolCallId } })
const result = (run: Lease, toolCallId: string, bytes = 6) => ({ ...leaseOf(run), toolCallId, status: "ok" as const, bytes })
const allow = async (f: Fixture, input: ReturnType<typeof lookup> | ReturnType<typeof send>, service = one) =>
  expect(unwrap(await service.callRunTool(f.worker, input))).toMatchObject({ kind: "allowed", idempotencyKey: `${input.runId}:${input.toolCallId}` })
const restore = (org: Organization, principal: string) => w.world.policy.grant(org.id, principal, ["run.execute"], ["pt-BR"])
const ended = (toolCallId: string, bytes = 6) => ({ toolCallId, status: "ok", bytes, run: { state: "failed", endReason: "revoked" } })

/** What the database holds of each call: its situation, its result and the attempt that proves its release. */
async function calls(runId: string) {
  const rows = await w.world.db.fresh<{ id: string; situation: string; status: string | null; bytes: number | null; attempt: number | null }>(
    "SELECT tool_call_id AS id, situation, status, bytes, allowed_attempt AS attempt FROM scriptum_run_tool_calls WHERE run_id = $1", [runId])
  return Object.fromEntries(rows.map(({ id, ...row }) => [id, row]))
}
const proof = async (runId: string, toolCallId: string) => (await calls(runId))[toolCallId]?.attempt
/** Everything but the calls: a late result may only change the call that it closes. */
async function around(f: Fixture) {
  const { calls: _calls, ...rest } = await footprint(w, f.org.id) as Record<string, unknown>
  return rest
}
const revokeAndEnd = async (f: Fixture, run: Lease, principal = delegator(f.org)) => {
  await revokeExecution(w, f.org, principal)
  expect(refusal(await one.renewLease(f.worker, leaseOf(run)))).toBe("access_denied:revoked")
}

/** Waits for a person on `ids`, gets them approved and resumes: the second attempt has not asked for them yet. */
async function resumed(f: Fixture, ids: string[], early: string[] = []) {
  const first = await f.open()
  for (const id of early) await allow(f, lookup(first, id))
  for (const id of ids) expect(unwrap(await one.callRunTool(f.worker, send(first, id)))).toMatchObject({ kind: "approval_required" })
  unwrap(await one.settleStep(f.worker, { ...leaseOf(first), stepIndex: 0, ...settled }))
  for (const { approvalId } of unwrap(await one.getRun(f.editor, { runId: first.runId })).approvals) {
    unwrap(await one.decideApproval(f.editor, { approvalId, decision: "approved" }))
  }
  const claim = await f.claim(first.runId)
  expect(claim.attempt).toBe(2)
  return { runId: first.runId, leaseToken: claim.leaseToken, first: leaseOf(first) }
}

it("E8 proof: it is the attempt of the last `allowed`, written once per attempt, and nobody outside the store sees it", async () => {
  const f = await fixture(w)
  const run = await resumed(f, ["approved", "never asked"], ["early"])
  expect(await calls(run.runId)).toMatchObject({ early: { situation: "allowed", attempt: 1 }, approved: { situation: "approved", attempt: null }, "never asked": { attempt: null } })
  await allow(f, send(run, "approved"))
  expect(await calls(run.runId)).toMatchObject({ early: { attempt: 1 }, approved: { situation: "approved", attempt: 2 }, "never asked": { attempt: null } })
  await allow(f, lookup(run, "early"), two)
  expect(await proof(run.runId, "early")).toBe(2)
  const before = (await footprint(w, f.org.id) as { calls: unknown }).calls
  await allow(f, send(run, "approved"))
  expect((await footprint(w, f.org.id) as { calls: unknown }).calls).toEqual(before)
  unwrap(await one.recordToolResult(f.worker, result(run, "approved")))
  expect(await calls(run.runId)).toMatchObject({ approved: { situation: "executed", status: "ok", attempt: 2 } })
  const detail = unwrap(await one.getRun(f.editor, { runId: run.runId }))
  for (const seen of [detail, await events(w, f.org.id), w.world.telemetry]) expect(JSON.stringify(seen)).not.toMatch(/allowed_?attempt/i)
})

it("E8 proof: an answer other than `allowed` proves nothing, and never erases an earlier proof of the attempt", async () => {
  const f = await fixture(w, { limits: { maxToolCalls: 4 } })
  const run = await f.open()
  const refused = async (input: Parameters<Service["callRunTool"]>[1], code: string) => expect(refusal(await one.callRunTool(f.worker, input))).toBe(code)
  await refused({ ...lookup(run, "bad"), args: {} }, "invalid_input")
  expect(unwrap(await one.callRunTool(f.worker, send(run, "waiting")))).toMatchObject({ kind: "approval_required" })
  await allow(f, lookup(run, "ready"))
  w.outage.registry = true
  try {
    await refused(lookup(run, "ready"), "unavailable")
    await refused(lookup(run, "new"), "unavailable")
  } finally { w.outage.registry = false }
  await refused({ ...lookup(run, "ready"), args: { term: "other" } }, "conflict")
  expect(await calls(run.runId)).toMatchObject({ bad: { attempt: null }, waiting: { attempt: null }, ready: { attempt: 1 } })
  expect(await proof(run.runId, "new")).toBeUndefined()

  const changed = w.tools.get("host:lookup")!
  w.tools.set("host:lookup", { ...changed, description: "Changed" })
  try { await refused(lookup(run, "ready"), "conflict:tool_changed") } finally { w.tools.set("host:lookup", changed) }
  expect(await proof(run.runId, "ready")).toBe(1)

  const full = await f.open()
  for (const id of ["1", "2", "3", "4"]) await allow(f, lookup(full, id))
  await refused(lookup(full, "5"), "conflict:tool_call_limit")
  expect(await proof(full.runId, "5")).toBeUndefined()
})

it("E8 proof: a release that does not commit is neither answered nor proven", async () => {
  const f = await fixture(w)
  const run = await resumed(f, ["approved"])
  unwrap(await one.reserveStep(f.worker, { ...leaseOf(run), stepIndex: 1, estimatedInputTokens: 100 }))
  // The lease is renewed after the proof, in the same transaction.
  for (const input of [send(run, "approved"), lookup(run, "new", 1)]) {
    let marked = 0
    w.before.set("markRunToolCallAllowed", () => { marked += 1 })
    w.before.set("renewRunAttempt", () => { throw new Error("injected") })
    try { await expect(one.callRunTool(f.worker, input)).rejects.toThrow("injected") } finally { w.before.clear() }
    expect(marked).toBe(1)
  }
  expect(await calls(run.runId)).toEqual({ approved: { situation: "approved", status: null, bytes: null, attempt: null } })
  await revokeAndEnd(f, run)
  expect(refusal(await one.recordToolResult(f.worker, result(run, "approved")))).toBe("access_denied:revoked")
})

it("E8 proof: two simultaneous requests of one call get the same answer and write one proof", async () => {
  const f = await fixture(w)
  const run = await resumed(f, ["approved"])
  let marked = 0
  w.before.set("markRunToolCallAllowed", () => { marked += 1 })
  const held = holdBefore(w, "renewRunAttempt", 0)
  try {
    const first = one.callRunTool(f.worker, send(run, "approved"))
    await held.arrived
    const second = two.callRunTool(f.worker, send(run, "approved"))
    await untilBlocked(w)
    held.release()
    const answers = [unwrap(await first), unwrap(await second)]
    expect(answers.map(answer => answer.kind === "allowed" && answer.idempotencyKey)).toEqual(Array(2).fill(`${run.runId}:approved`))
  } finally { w.before.clear() }
  expect(marked).toBe(1)
  expect(await proof(run.runId, "approved")).toBe(2)
})

it.each([["the delegator", delegator], ["the bound delegation", delegation]] as const)("E8/H: after revoking %s, every effect in flight is recorded once and the run ends once", async (_, principal) => {
  const f = await fixture(w)
  const run = await f.open()
  for (const id of ["a", "b", "c"]) await allow(f, lookup(run, id))
  await revokeExecution(w, f.org, principal(f.org))
  expect(unwrap(await one.recordToolResult(f.worker, result(run, "a")))).toEqual(ended("a"))
  await expectEnded(w, f.org.id, run.runId, "failed", "revoked")
  const before = await around(f)
  w.world.telemetry.length = 0
  expect(unwrap(await two.recordToolResult(f.worker, result(run, "b", 7)))).toEqual(ended("b", 7))
  expect(unwrap(await one.recordToolResult(f.worker, { ...result(run, "c", 0), status: "timeout" }))).toEqual({ ...ended("c", 0), status: "timeout" })
  expect(await calls(run.runId)).toEqual({
    a: { situation: "executed", status: "ok", bytes: 6, attempt: 1 }, b: { situation: "executed", status: "ok", bytes: 7, attempt: 1 },
    c: { situation: "executed", status: "timeout", bytes: 0, attempt: 1 },
  })
  // No run, attempt, lease, approval, budget, memory or domain event changes; the command still reaches the telemetry port.
  expect(await around(f)).toEqual(before)
  expect(w.world.telemetry.map(({ command, outcome }) => [command, outcome])).toEqual(Array(2).fill(["recordToolResult", "ok"]))
})

/** Every other write that may be the first one to learn of the revocation. */
const finders: Record<string, (f: Fixture, run: Lease & { attempt: number }, service: Service) => Promise<unknown>> = {
  renewLease: (f, run, service) => service.renewLease(f.worker, leaseOf(run)),
  reserveStep: (f, run, service) => service.reserveStep(f.worker, { ...leaseOf(run), stepIndex: 1, estimatedInputTokens: 1 }),
  callRunTool: (f, run, service) => service.callRunTool(f.worker, lookup(run, "late")),
  settleStep: (f, run, service) => service.settleStep(f.worker, { ...leaseOf(run), stepIndex: 0, ...settled }),
  finishRun: (f, run, service) => service.finishRun(f.worker, { ...leaseOf(run), outcome: "succeeded" }),
  registerMemoryWrite: (f, run, service) => service.registerMemoryWrite(f.worker, { ...leaseOf(run), attempt: run.attempt }),
}
it.each(Object.keys(finders))("E8: %s learns of the revocation first, and the effect in flight is still recorded", async name => {
  for (const principal of [delegator, delegation]) {
    const f = await fixture(w)
    const run = await f.open()
    await allow(f, lookup(run, "effect"))
    unwrap(await one.callRunTool(f.worker, send(run, "pending")))
    await revokeExecution(w, f.org, principal(f.org))
    const found = await finders[name]!(f, run, two) as { ok: boolean }
    expect(found.ok).toBe(name === "settleStep")
    await expectEnded(w, f.org.id, run.runId, "failed", "revoked")
    const before = await around(f)
    expect(unwrap(await one.recordToolResult(f.worker, result(run, "effect")))).toEqual(ended("effect"))
    expect(await calls(run.runId)).toMatchObject({ effect: { situation: "executed", status: "ok", bytes: 6 }, pending: { situation: "cancelled", status: null } })
    expect(await around(f)).toEqual(before)
  }
})

it("E8: a claim of another covered executor ends the run, and only the original executor records", async () => {
  const f = await fixture(w)
  const run = await f.open()
  await allow(f, lookup(run, "effect"))
  const other: Context = { ...f.worker, actor: { id: `executor-${randomUUID()}`, kind: "agent" } }
  w.world.policy.grant(f.org.id, `executor:${other.actor.id}`, execution, ["en", "pt-BR"])
  await revokeExecution(w, f.org, delegator(f.org))
  expect(refusal(await two.claimRun(other, { runId: run.runId }))).toBe("access_denied:revoked")
  await expectEnded(w, f.org.id, run.runId, "failed", "revoked")
  expect(refusal(await two.recordToolResult(other, result(run, "effect")))).toBe("access_denied")
  expect(unwrap(await one.recordToolResult(f.worker, result(run, "effect")))).toEqual(ended("effect"))
})

it("E8/G: an old approval released in the resumed attempt is recorded after the end, and the approval stays as it was decided", async () => {
  for (const access of ["denied", "restored"]) {
    const f = await fixture(w)
    const run = await resumed(f, ["approved"])
    await allow(f, send(run, "approved"))
    await revokeAndEnd(f, run)
    if (access === "restored") restore(f.org, delegator(f.org))
    const before = await around(f)
    expect(unwrap(await one.recordToolResult(f.worker, result(run, "approved")))).toEqual(ended("approved"))
    expect(await around(f)).toEqual(before)
    expect(await inStore(w, tx => tx.listRunApprovals(f.org.id, run.runId))).toMatchObject([{ state: "approved" }])
    expect(await terminalEvents(w, f.org.id, run.runId)).toEqual([["run.failed", "revoked"]])
    // The run is over whoever has access now.
    expect(refusal(await one.renewLease(f.worker, leaseOf(run)))).toBe(access === "restored" ? "conflict:revoked" : "access_denied:revoked")
  }
})

/** Refuses twice, before and after the access returns, and compares every row of the organization. */
async function refusedTwice(f: Fixture, attempt: () => Promise<unknown>, [denied, restored]: readonly [string, string], label = "") {
  const before = await footprint(w, f.org.id)
  expect(refusal(await attempt() as never), `${label} denied`).toBe(denied)
  restore(f.org, delegator(f.org))
  expect(refusal(await attempt() as never), `${label} restored`).toBe(restored)
  expect(await footprint(w, f.org.id), label).toEqual(before)
  await revokeExecution(w, f.org, delegator(f.org))
}
const notAllowed = ["conflict:not_allowed", "conflict:not_allowed"] as const
const outside = ["access_denied:revoked", "conflict:revoked"] as const

it("E8 refusals: each ineligible call and each release that this attempt cannot prove", async () => {
  const f = await fixture(w, { autonomy: "supervised" })
  const first = await f.open()
  await allow(f, lookup(first, "earlier attempt"))
  expect(refusal(await one.callRunTool(f.worker, { ...lookup(first, "invalid"), args: {} }))).toBe("invalid_input")
  const proposal = { ...leaseOf(first), stepIndex: 0, toolCallId: "scriptum approved", tool: "propose_revision", args: { content: content("R", "r") } }
  for (const input of [send(first, "approved only"), send(first, "denied"), send(first, "expired"), proposal]) {
    expect(unwrap(await one.callRunTool(f.worker, input))).toMatchObject({ kind: "approval_required" })
  }
  unwrap(await one.settleStep(f.worker, { ...leaseOf(first), stepIndex: 0, ...settled }))
  for (const { approvalId, toolCallId } of unwrap(await one.getRun(f.editor, { runId: first.runId })).approvals) {
    if (toolCallId !== "expired") unwrap(await one.decideApproval(f.editor, { approvalId, decision: toolCallId === "denied" ? "denied" : "approved" }))
  }
  w.clock.advance(604_800_001)
  unwrap(await one.reapRuns({}))
  const run = { runId: first.runId, leaseToken: (await f.claim(first.runId)).leaseToken }
  unwrap(await one.reserveStep(f.worker, { ...run, stepIndex: 1, estimatedInputTokens: 100 }))
  expect(unwrap(await one.callRunTool(f.worker, { ...run, stepIndex: 1, toolCallId: "scriptum executed", tool: "read_task_variant", args: { language: "pt-BR" } }))).toMatchObject({ kind: "executed" })
  expect(unwrap(await one.callRunTool(f.worker, send(run, "pending", 1)))).toMatchObject({ kind: "approval_required" })
  await allow(f, lookup(run, "proven", 1))
  expect(await calls(run.runId)).toMatchObject({
    "earlier attempt": { situation: "allowed", attempt: 1 }, invalid: { situation: "invalid_input" }, "approved only": { situation: "approved", attempt: null },
    denied: { situation: "denied" }, expired: { situation: "expired" }, "scriptum approved": { situation: "approved", attempt: null },
    "scriptum executed": { situation: "executed", status: null, attempt: null }, pending: { situation: "pending" }, proven: { situation: "allowed", attempt: 2 },
  })
  // A pending call only exists while the run is active: the refusal does not even end it.
  await revokeExecution(w, f.org, delegator(f.org))
  await refusedTwice(f, () => one.recordToolResult(f.worker, result(run, "pending")), notAllowed, "pending")
  expect(await runRow(w, f.org.id, run.runId)).toMatchObject({ state: "running" })

  expect(refusal(await one.renewLease(f.worker, run))).toBe("access_denied:revoked")
  await expectEnded(w, f.org.id, run.runId, "failed", "revoked")
  expect((await calls(run.runId)).pending).toMatchObject({ situation: "cancelled" })
  for (const id of ["pending", "invalid", "denied", "expired", "scriptum approved", "scriptum executed", "unknown"]) {
    await refusedTwice(f, () => one.recordToolResult(f.worker, result(run, id)), notAllowed, id)
  }
  for (const id of ["approved only", "earlier attempt"]) await refusedTwice(f, () => one.recordToolResult(f.worker, result(run, id)), outside, id)
  // The same run, instant and caller: only the proof was missing.
  expect(unwrap(await one.recordToolResult(f.worker, result(run, "proven")))).toEqual(ended("proven"))
})

it("E8 refusals: a denied executor, another delegation and the token in other hands learn nothing", async () => {
  const f = await fixture(w)
  const run = await f.open()
  await allow(f, lookup(run, "effect"))
  await revokeAndEnd(f, run)
  const covered: Context = { ...f.worker, actor: { id: `executor-${randomUUID()}`, kind: "agent" } }
  const otherDelegation: Context = { ...f.worker, delegationId: `delegation-${randomUUID()}` }
  w.world.policy.grant(f.org.id, `executor:${covered.actor.id}`, execution, ["en", "pt-BR"])
  w.world.policy.grant(f.org.id, `delegation:${otherDelegation.delegationId}`, execution, ["en", "pt-BR"])
  for (const ctx of [covered, otherDelegation, { organizationId: f.org.id, actor: f.worker.actor }, f.editor]) {
    await refusedTwice(f, () => one.recordToolResult(ctx, result(run, "effect")), ["access_denied", "access_denied"])
  }
  await revokeExecution(w, f.org, executor(f.org))
  await refusedTwice(f, () => one.recordToolResult(f.worker, result(run, "effect")), ["access_denied", "access_denied"], "denied executor")
  restore(f.org, executor(f.org))
  expect(unwrap(await one.recordToolResult(f.worker, result(run, "effect")))).toEqual(ended("effect"))
})

it("E8 refusals: a recorded result is not written again, equal or not", async () => {
  const f = await fixture(w)
  const run = await f.open()
  await allow(f, lookup(run, "effect"))
  await revokeAndEnd(f, run)
  unwrap(await one.recordToolResult(f.worker, result(run, "effect")))
  await refusedTwice(f, () => two.recordToolResult(f.worker, result(run, "effect", 7)), ["access_denied:revoked", "conflict"], "different")
  const before = await footprint(w, f.org.id)
  expect(refusal(await two.recordToolResult(f.worker, result(run, "effect")))).toBe("access_denied:revoked")
  restore(f.org, delegator(f.org))
  expect(unwrap(await two.recordToolResult(f.worker, result(run, "effect")))).toEqual(ended("effect"))
  expect(await footprint(w, f.org.id)).toEqual(before)
})

it("E8 refusals: the token of an earlier attempt, and an attempt that had closed before the revocation", async () => {
  const f = await fixture(w)
  const run = await resumed(f, ["approved"], ["early"])
  await allow(f, lookup(run, "early"))
  await revokeAndEnd(f, run)
  await refusedTwice(f, () => one.recordToolResult(f.worker, result(run.first, "early")), outside, "old token")
  expect(unwrap(await one.recordToolResult(f.worker, result(run, "early")))).toEqual(ended("early"))

  // Closed by the approval, then ended as revoked by the next claim: its deadline is ahead, but not its window.
  const g = await fixture(w)
  const waiting = await g.open()
  await allow(g, lookup(waiting, "early"))
  unwrap(await one.callRunTool(g.worker, send(waiting, "approved")))
  unwrap(await one.settleStep(g.worker, { ...leaseOf(waiting), stepIndex: 0, ...settled }))
  const [approval] = unwrap(await one.getRun(g.editor, { runId: waiting.runId })).approvals
  unwrap(await one.decideApproval(g.editor, { approvalId: approval!.approvalId, decision: "approved" }))
  await revokeExecution(w, g.org, delegator(g.org))
  expect(refusal(await one.claimRun(g.worker, { runId: waiting.runId }))).toBe("access_denied:revoked")
  await expectEnded(w, g.org.id, waiting.runId, "failed", "revoked")
  await refusedTwice(g, () => one.recordToolResult(g.worker, result(waiting, "early")), outside, "closed attempt")
})

it("E8 refusals: only `revoked` opens the window; other ends keep refusing an effect in flight", async () => {
  const ends: Record<string, (f: Fixture, run: Lease) => Promise<unknown>> = {
    cancelled: (f, run) => one.cancelRun(f.editor, { runId: run.runId }),
    worker_failed: (f, run) => one.finishRun(f.worker, { ...leaseOf(run), outcome: "failed", code: "worker_error" }),
    completed: (f, run) => one.finishRun(f.worker, { ...leaseOf(run), outcome: "succeeded" }),
  }
  for (const [reason, end] of Object.entries(ends)) {
    const f = await fixture(w)
    const run = await f.open()
    await allow(f, lookup(run, "effect"))
    unwrap(await end(f, run) as never)
    await revokeExecution(w, f.org, delegator(f.org))
    await refusedTwice(f, () => one.recordToolResult(f.worker, result(run, "effect")), ["access_denied:revoked", `conflict:${reason}`], reason)
  }
})

it("E8 refusals: a policy that cannot decide, or that keeps moving, writes nothing", async () => {
  const f = await fixture(w)
  const run = await f.open()
  await allow(f, lookup(run, "effect"))
  await revokeAndEnd(f, run)
  const before = await footprint(w, f.org.id)
  w.world.policy.failure = new Error("policy down")
  try { expect(refusal(await one.recordToolResult(f.worker, result(run, "effect")))).toBe("unavailable") } finally { w.world.policy.failure = undefined }
  w.world.hooks.authorized = () => one.advancePolicyVersion(f.org.id).then(() => undefined)
  try { expect(refusal(await one.recordToolResult(f.worker, result(run, "effect")))).toBe("unavailable") } finally { delete w.world.hooks.authorized }
  expect(await footprint(w, f.org.id)).toEqual(before)
  expect(unwrap(await one.recordToolResult(f.worker, result(run, "effect")))).toEqual(ended("effect"))
})

it("E8 deadline: the instant is read after the last lock, so a request made in time and served at the deadline is refused", async () => {
  for (const [margin, access] of [[1, "denied"], [0, "denied"], [0, "restored"]] as const) {
    const f = await fixture(w)
    const run = await f.open()
    await allow(f, lookup(run, "effect"))
    await revokeAndEnd(f, run)
    if (access === "restored") restore(f.org, delegator(f.org))
    const { leaseExpiresAt } = (await inStore(w, tx => tx.getRunAttempt(f.org.id, run.runId, 1, false)))!
    const before = await footprint(w, f.org.id)
    const blocker = await w.world.db.pool().connect()
    try {
      await blocker.query("BEGIN")
      await blocker.query("SELECT 1 FROM scriptum_run_tool_calls WHERE run_id = $1 AND tool_call_id = 'effect' FOR UPDATE", [run.runId])
      expect(w.clock.now().getTime()).toBeLessThan(leaseExpiresAt.getTime())
      const recording = one.recordToolResult(f.worker, result(run, "effect"))
      await untilBlocked(w)
      w.clock.current = leaseExpiresAt.getTime() - margin
      await blocker.query("COMMIT")
      if (margin === 1) expect(unwrap(await recording)).toEqual(ended("effect"))
      else {
        expect(refusal(await recording)).toBe(access === "denied" ? "access_denied:revoked" : "conflict:revoked")
        expect(await footprint(w, f.org.id)).toEqual(before)
      }
    } finally { blocker.release() }
  }
})

it("E8 deadline: a result accepted in time may commit after it, and a read without locks in between proves nothing", async () => {
  const f = await fixture(w)
  const run = await f.open()
  await allow(f, lookup(run, "effect"))
  await revokeAndEnd(f, run)
  const writing = holdBefore(w, "updateRunToolCall", 0)
  const recording = one.recordToolResult(f.worker, result(run, "effect"))
  await writing.arrived
  w.clock.advance(120_000)
  const seen = async () => unwrap(await two.getRun(f.editor, { runId: run.runId })).toolCalls.map(({ status }) => status)
  restore(f.org, delegator(f.org))
  expect(await seen()).toEqual([null])
  writing.release()
  expect(unwrap(await recording)).toEqual(ended("effect"))
  expect(await seen()).toEqual(["ok"])
})

it("E8 orders: a release and a revocation that meet at the policy lock", async () => {
  const first = await fixture(w)
  const released = await first.open()
  const releasing = holdBefore(w, "renewRunAttempt", 0)
  const calling = one.callRunTool(first.worker, lookup(released, "effect"))
  await releasing.arrived
  const revoking = revokeExecution(w, first.org, delegator(first.org))
  await untilBlocked(w)
  releasing.release()
  expect(unwrap(await calling)).toMatchObject({ kind: "allowed" })
  await revoking
  expect(refusal(await one.renewLease(first.worker, leaseOf(released)))).toBe("access_denied:revoked")
  expect(unwrap(await one.recordToolResult(first.worker, result(released, "effect")))).toEqual(ended("effect"))

  // D: the revocation commits first, so nothing was released.
  const second = await fixture(w)
  const refused = await second.open()
  const decided = holdBefore(w, "lockPolicyVersion", 0)
  const asking = one.callRunTool(second.worker, lookup(refused, "effect"))
  await decided.arrived
  await revokeExecution(w, second.org, delegator(second.org))
  decided.release()
  expect(refusal(await asking)).toBe("access_denied:revoked")
  expect(await calls(refused.runId)).toEqual({})
  expect(refusal(await one.recordToolResult(second.worker, result(refused, "effect")))).toBe("conflict:not_allowed")
  await expectEnded(w, second.org.id, refused.runId, "failed", "revoked")
})

it("E8 orders: a lost answer and a repetition refused as revoked keep the first release, and its result is accepted", async () => {
  const f = await fixture(w)
  const run = await resumed(f, ["approved"])
  await allow(f, send(run, "approved")) // the worker never reads this answer
  await revokeExecution(w, f.org, delegator(f.org))
  expect(refusal(await two.callRunTool(f.worker, send(run, "approved")))).toBe("access_denied:revoked")
  await expectEnded(w, f.org.id, run.runId, "failed", "revoked")
  expect(await proof(run.runId, "approved")).toBe(2)
  expect(unwrap(await one.recordToolResult(f.worker, result(run, "approved")))).toEqual(ended("approved"))
})

it("E8 orders: the executor loses access around the policy lock of the result", async () => {
  const before = await fixture(w)
  const denied = await before.open()
  await allow(before, lookup(denied, "effect"))
  await revokeAndEnd(before, denied)
  const decided = holdBefore(w, "lockPolicyVersion", 0)
  const late = one.recordToolResult(before.worker, result(denied, "effect"))
  await decided.arrived
  await revokeExecution(w, before.org, executor(before.org))
  const rows = await footprint(w, before.org.id)
  decided.release()
  expect(refusal(await late)).toBe("access_denied")
  expect(await footprint(w, before.org.id)).toEqual(rows)

  const after = await fixture(w)
  const written = await after.open()
  await allow(after, lookup(written, "effect"))
  await revokeAndEnd(after, written)
  const writing = holdBefore(w, "updateRunToolCall", 0)
  const recording = one.recordToolResult(after.worker, result(written, "effect"))
  await writing.arrived
  const revoking = revokeExecution(w, after.org, executor(after.org))
  await untilBlocked(w)
  writing.release()
  expect(unwrap(await recording)).toEqual(ended("effect"))
  await revoking
  expect(refusal(await one.recordToolResult(after.worker, result(written, "effect")))).toBe("access_denied")
  expect(await calls(written.runId)).toMatchObject({ effect: { status: "ok", bytes: 6 } })
})

it.each([["equal", 6], ["different", 7]] as const)("E8 orders: two simultaneous %s results write one", async (kind, bytes) => {
  for (const access of ["denied", "restored"]) {
    const f = await fixture(w)
    const run = await f.open()
    await allow(f, lookup(run, "effect"))
    await revokeAndEnd(f, run)
    if (access === "restored") restore(f.org, delegator(f.org))
    const writing = holdBefore(w, "updateRunToolCall", 0)
    const first = one.recordToolResult(f.worker, result(run, "effect"))
    await writing.arrived
    const second = two.recordToolResult(f.worker, result(run, "effect", bytes))
    await untilBlocked(w)
    writing.release()
    expect(unwrap(await first)).toEqual(ended("effect"))
    if (access === "denied") expect(refusal(await second)).toBe("access_denied:revoked")
    else if (kind === "equal") expect(unwrap(await second)).toEqual(ended("effect"))
    else expect(refusal(await second)).toBe("conflict")
    expect(await calls(run.runId)).toMatchObject({ effect: { status: "ok", bytes: 6 } })
    expect(await terminalEvents(w, f.org.id, run.runId)).toHaveLength(1)
  }
})

it("E8 orders: `cancelRun` and the write that learns of the revocation meet at the run, and the first one decides", async () => {
  const f = await fixture(w)
  const cancelled = await f.open()
  await allow(f, lookup(cancelled, "effect"))
  await revokeExecution(w, f.org, delegator(f.org))
  const cancelling = holdBefore(w, "endRunAttempt", 1)
  const cancel = two.cancelRun(f.editor, { runId: cancelled.runId })
  await cancelling.arrived
  const renewing = one.renewLease(f.worker, leaseOf(cancelled))
  await untilBlocked(w)
  cancelling.release()
  unwrap(await cancel)
  expect(refusal(await renewing)).toBe("access_denied:revoked")
  await expectEnded(w, f.org.id, cancelled.runId, "cancelled", "cancelled")
  await refusedTwice(f, () => one.recordToolResult(f.worker, result(cancelled, "effect")), ["access_denied:revoked", "conflict:cancelled"])

  const g = await fixture(w)
  const revoked = await g.open()
  await allow(g, lookup(revoked, "effect"))
  await revokeExecution(w, g.org, delegator(g.org))
  const ending = holdBefore(w, "endRunAttempt", 0)
  const finding = one.renewLease(g.worker, leaseOf(revoked))
  await ending.arrived
  const tooLate = two.cancelRun(g.editor, { runId: revoked.runId })
  await untilBlocked(w)
  ending.release()
  expect(refusal(await finding)).toBe("access_denied:revoked")
  expect(refusal(await tooLate)).toBe("conflict:revoked")
  expect(unwrap(await one.recordToolResult(g.worker, result(revoked, "effect")))).toEqual(ended("effect"))
  await expectEnded(w, g.org.id, revoked.runId, "failed", "revoked")
})

it("E8: an effect recorded late leaves the open step to its own settlement, once and at its real cost", async () => {
  const f = await fixture(w)
  const run = await f.open()
  await allow(f, lookup(run, "effect"))
  await revokeAndEnd(f, run)
  unwrap(await one.recordToolResult(f.worker, result(run, "effect")))
  expect((await budget(w, f.org.id)).reserved).toBeGreaterThan(0)
  expect(unwrap(await one.settleStep(f.worker, { ...leaseOf(run), stepIndex: 0, ...settled }))).toMatchObject({ costMicros: 200, run: { endReason: "revoked" } })
  expect(await budget(w, f.org.id)).toEqual({ settled: 200, reserved: 0 })
})

/** A service over a store of the host: `change` edits the primitives of a transaction, and `names` the mark. */
function hosted(change: (tx: AgentsStoreTransaction) => Partial<AgentsStoreTransaction>, names: (all: readonly string[]) => readonly string[] = all => all) {
  const current = createPostgresStore({ pool: w.world.db.pool() }) as AgentsStore & Store
  const store: AgentsStore = {
    [AGENTS_STORE]: { version: 1, primitives: names(current[AGENTS_STORE].primitives) },
    transaction: work => current.transaction(tx => work({ ...tx, ...change(tx) })),
  }
  return createScriptum({
    policy: w.world.policy, blocks, languages: ["en", "pt-BR", "es"], clock: w.clock, store: store as unknown as Store,
    agents: { enabled: true, models: { describe: async ({ capability }) => w.models.get(capability) ?? null }, tools: { describe: async ({ toolId }) => w.tools.get(toolId) ?? null } },
  }) as Service
}
/** The same call through a store: released, its run revoked and ended, and its result reported. */
async function cycle(service: Service) {
  const f = await fixture(w)
  const run = await resumed(f, ["approved"])
  await allow(f, send(run, "approved"), service)
  await revokeExecution(w, f.org, delegator(f.org))
  expect(refusal(await service.renewLease(f.worker, leaseOf(run)))).toBe("access_denied:revoked")
  const recorded = await service.recordToolResult(f.worker, result(run, "approved"))
  return { f, run, outcome: recorded.ok ? recorded.value : refusal(recorded), column: await proof(run.runId, "approved") }
}
const release = "markRunToolCallAllowed"

it("E8 stores: a store of the host that writes and returns the release goes through the whole cycle", async () => {
  const kept = new Map<string, number>()
  const own = hosted(tx => ({
    async markRunToolCallAllowed(org, runId, toolCallId, attempt) { kept.set(`${org}|${runId}|${toolCallId}`, attempt); return true },
    async getRunToolCall(org, runId, toolCallId, lock) {
      const { allowedAttempt: _column, ...call } = await tx.getRunToolCall(org, runId, toolCallId, lock) ?? {}
      return "runId" in call ? { ...call, allowedAttempt: kept.get(`${org}|${runId}|${toolCallId}`) ?? null } as never : null
    },
  }))
  expect(await cycle(own)).toMatchObject({ outcome: ended("approved"), column: null })
  expect([...kept.values()]).toEqual([2])
})

it("E8 stores: without the primitive, or without its answer, calls are allowed and the late result is refused as before", async () => {
  const without = (tx: AgentsStoreTransaction) => { const { [release]: _method, ...rest } = tx; return rest }
  const forgetful = (tx: AgentsStoreTransaction): Partial<AgentsStoreTransaction> => ({
    async getRunToolCall(...args) { const { allowedAttempt: _hidden, ...call } = await tx.getRunToolCall(...args) ?? {}; return "runId" in call ? call as never : null },
  })
  const stores = {
    "written for 0.7": hosted(tx => ({ ...without(tx), [release]: undefined as never }), all => all.filter(name => name !== release)),
    "a wrapper that copies the mark and not the method": hosted(() => ({ [release]: undefined as never })),
    "a method that the mark does not name": hosted(() => ({}), all => all.filter(name => name !== release)),
    "writes and does not return it": hosted(forgetful),
  }
  for (const [name, service] of Object.entries(stores)) {
    const { run, outcome, column } = await cycle(service)
    expect(outcome, name).toBe("access_denied:revoked")
    expect(column, name).toBe(name.startsWith("writes") ? 2 : null)
    expect(await calls(run.runId), name).toMatchObject({ approved: { situation: "approved", status: null } })
    // An active run never needed the proof.
    const g = await fixture(w)
    const open = await g.open()
    await allow(g, lookup(open, "effect"), service)
    expect(unwrap(await service.recordToolResult(g.worker, result(open, "effect"))), name).toMatchObject({ run: { state: "running" } })
  }
})

it("E8 stores: a store that fails to write the release never lets the call go", async () => {
  const failing = hosted(() => ({ markRunToolCallAllowed: async () => false }))
  const f = await fixture(w)
  const run = await resumed(f, ["approved"])
  const before = await footprint(w, f.org.id)
  expect(refusal(await failing.callRunTool(f.worker, send(run, "approved")))).toBe("unavailable")
  expect(await footprint(w, f.org.id)).toEqual(before)
})

/** Stores over the same tables that do not offer the primitive in full. The column still reaches them in every row. */
const nameless = (all: readonly string[]) => all.filter(name => name !== release)
const methodless = () => ({ [release]: undefined as never })
const partial: Record<string, () => Service> = {
  "without the name in its mark": () => hosted(() => ({}), nameless),
  "without the method": () => hosted(methodless),
  "without either": () => hosted(methodless, nameless),
}

it.each(Object.keys(partial))("E8 stores: an instance over a store %s refuses a release that another instance proved", async name => {
  const other = partial[name]!()
  const f = await fixture(w)
  const run = await resumed(f, ["approved"])
  await allow(f, send(run, "approved"))
  await revokeAndEnd(f, run)
  expect(await proof(run.runId, "approved")).toBe(2)
  await refusedTwice(f, () => other.recordToolResult(f.worker, result(run, "approved", 17)), outside, name)
  // The proof was genuine: the instance that offers the primitive takes the same report, and then both know the result.
  expect(unwrap(await one.recordToolResult(f.worker, result(run, "approved", 17)))).toEqual(ended("approved", 17))
  await refusedTwice(f, () => other.recordToolResult(f.worker, result(run, "approved", 18)), ["access_denied:revoked", "conflict"], `${name}, recorded`)
  restore(f.org, delegator(f.org))
  expect(unwrap(await other.recordToolResult(f.worker, result(run, "approved", 17)))).toEqual(ended("approved", 17))
})

it("E8 stores: a field with the same name proves nothing without the primitive, nor without a release in the attempt", async () => {
  const claims = (attempt: number | null) => (tx: AgentsStoreTransaction): Partial<AgentsStoreTransaction> => ({
    async getRunToolCall(...args) { const call = await tx.getRunToolCall(...args); return call && { ...call, allowedAttempt: attempt } },
  })
  const f = await fixture(w)
  const run = await resumed(f, ["approved"], ["earlier"])
  await revokeAndEnd(f, run)
  // The field names the attempt that ended, but the store never said that it keeps releases.
  const unmarked = hosted(claims(2), nameless)
  const unwritten = hosted(tx => ({ ...claims(2)(tx), ...methodless() }))
  for (const service of [unmarked, unwritten]) await refusedTwice(f, () => service.recordToolResult(f.worker, result(run, "approved")), outside)
  // The store keeps releases, and this attempt has none.
  for (const attempt of [null, 1, 3]) await refusedTwice(f, () => hosted(claims(attempt)).recordToolResult(f.worker, result(run, "approved")), outside, String(attempt))
  await refusedTwice(f, () => hosted(() => ({})).recordToolResult(f.worker, result(run, "earlier")), outside, "earlier attempt")
})

it("E8 stores: a store without the primitive keeps the other late windows, of the open step and of the archived agent", async () => {
  for (const make of Object.values(partial)) {
    const service = make()
    const f = await fixture(w)
    const run = await f.open()
    await revokeAndEnd(f, run)
    expect(unwrap(await service.settleStep(f.worker, { ...leaseOf(run), stepIndex: 0, ...settled }))).toMatchObject({ costMicros: 200, run: { endReason: "revoked" } })
    const g = await fixture(w)
    const archived = await g.open()
    await allow(g, lookup(archived, "effect"), service)
    unwrap(await one.archiveAgent(g.editor, { agentId: g.agentId, expectedCurrentVersionId: g.agentVersionId }))
    expect(refusal(await one.renewLease(g.worker, leaseOf(archived)))).toBe("conflict:agent_archived")
    expect(unwrap(await service.recordToolResult(g.worker, result(archived, "effect")))).toMatchObject({ run: { endReason: "agent_archived" } })
  }
})
