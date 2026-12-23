import { afterAll, beforeAll, expect, it } from "vitest"
import type { PolicyAction } from "../src/index.ts"
import {
  createAgentsWorld, delegation, delegator, events, execution, expectEnded, fixture, footprint, inStore, refusal, revokeExecution, runRow,
  type AgentsWorld, type Fixture, type Service,
} from "./support/agents.ts"
import { agent, content, unwrap } from "./support/world.ts"

const languages = ["en", "pt-BR", "es"]
const DAY = 86_400_000
let w: AgentsWorld
let service: Service
beforeAll(async () => { w = await createAgentsWorld(); service = w.services[0]! })
afterAll(async () => {
  expect(w.world.lockViolations).toEqual([])
  await w?.close()
})

const revokeDelegation = (f: Fixture) => w.world.policy.revoke(f.org.id, delegation(f.org), execution, languages)
const attempts = async (f: Fixture, runId: string) => (await inStore(w, tx => tx.listRunAttempts(f.org.id, runId))).length

const endings = {
  cancelRun: async (f: Fixture, runId: string) => { unwrap(await service.cancelRun(f.editor, { runId })) },
  max_age: async () => {
    w.clock.advance(14 * DAY)
    unwrap(await service.reapRuns({}))
  },
}

it.each(["cancelRun", "max_age"] as const)("item 3: a delegation revoked before the first claim starts no attempt and the run ends once by %s", async ending => {
  const f = await fixture(w)
  const runId = await f.start()
  await revokeDelegation(f)
  const before = await footprint(w, f.org.id)
  for (let claim = 0; claim < 3; claim++) expect(refusal(await service.claimRun(f.worker, { runId }))).toBe("access_denied")
  expect(await footprint(w, f.org.id)).toEqual(before)
  await endings[ending](f, runId)
  expect(refusal(await service.claimRun(f.worker, { runId }))).toBe("access_denied")
  await expectEnded(w, f.org.id, runId, ending === "cancelRun" ? "cancelled" : "failed", ending === "cancelRun" ? "cancelled" : "max_age")
  expect(await attempts(f, runId)).toBe(0)
})

it.each(["cancelRun", "max_age"] as const)("item 3: with the worker gone, a revoked delegation gets no new attempt and the run ends once by %s", async ending => {
  const f = await fixture(w)
  const id = "relief-worker"
  w.world.policy.covers.set(f.worker.delegationId!, new Set([f.worker.actor.id, id]))
  w.world.policy.grant(f.org.id, `executor:${id}`, execution, languages)
  const relief = { ...f.worker, actor: { id, kind: "agent" as const } }
  const { runId } = await f.open()
  await revokeDelegation(f)
  w.clock.advance(61_000)
  unwrap(await service.reapRuns({}))
  expect(await runRow(w, f.org.id, runId)).toMatchObject({ state: "queued", currentAttempt: 1 })
  const before = await footprint(w, f.org.id)
  for (let claim = 0; claim < 3; claim++) expect(refusal(await service.claimRun(relief, { runId }))).toBe("access_denied")
  expect(await footprint(w, f.org.id)).toEqual(before)
  await endings[ending](f, runId)
  await expectEnded(w, f.org.id, runId, ending === "cancelRun" ? "cancelled" : "failed", ending === "cancelRun" ? "cancelled" : "max_age")
  expect(await attempts(f, runId)).toBe(1)
})

it("item 3: a delegator revoked while the run is queued ends it as revoked on the next claim, without an attempt", async () => {
  const f = await fixture(w)
  const runId = await f.start()
  await revokeExecution(w, f.org, delegator(f.org))
  expect(refusal(await service.claimRun(f.worker, { runId }))).toBe("access_denied:revoked")
  await expectEnded(w, f.org.id, runId, "failed", "revoked")
  expect(await attempts(f, runId)).toBe(0)
})

it("item 2: stopping a worker, moving its work and withdrawing the delegation are three outcomes, as the manual says", async () => {
  const f = await fixture(w)
  const id = "next-worker"
  const covered = new Set([f.worker.actor.id])
  w.world.policy.covers.set(f.worker.delegationId!, covered)
  w.world.policy.grant(f.org.id, `executor:${id}`, execution, languages)
  const next = { ...f.worker, actor: { id, kind: "agent" as const } }
  const stopped = await f.open()
  await revokeExecution(w, f.org, `executor:${f.worker.actor.id}`)
  expect(refusal(await service.renewLease(f.worker, { runId: stopped.runId, leaseToken: stopped.leaseToken }))).toBe("access_denied")
  covered.add(id)
  w.clock.advance(61_000)
  // Another delegation cannot continue the run; the same one with the new worker can.
  expect(refusal(await service.claimRun({ ...next, delegationId: "new-delegation" }, { runId: stopped.runId }))).toBe("access_denied")
  const { leaseToken } = await f.claim(stopped.runId, { worker: next })
  covered.delete(f.worker.actor.id)
  await service.advancePolicyVersion(f.org.id)
  unwrap(await service.renewLease(next, { runId: stopped.runId, leaseToken }))
  // Taking the holder itself out of the delegation withdraws the authority it was working with.
  covered.delete(id)
  await service.advancePolicyVersion(f.org.id)
  expect(refusal(await service.renewLease(next, { runId: stopped.runId, leaseToken }))).toBe("access_denied:revoked")
  await expectEnded(w, f.org.id, stopped.runId, "failed", "revoked")

  // Before the first claim the run belongs to no delegation: the revoked one is refused, another one may take it.
  const queued = await f.start()
  expect(refusal(await service.claimRun(next, { runId: queued }))).toBe("access_denied")
  w.world.policy.grant(f.org.id, "delegation:other", execution, languages)
  await f.claim(queued, { worker: { ...next, delegationId: "other" } })
})

it.each([
  ["revision", "propose_translation", { result: content("T", "t") }, "translation.complete"],
  ["translation", "propose_revision", { content: content("R", "r") }, "revision.propose"],
] as const)("item 4: in a %s run, %s is an invalid call, recorded and counted, even when nobody holds its action", async (task, tool, args, action) => {
  const f = await fixture(w, { task, limits: { maxToolCalls: 1 } })
  const { runId, leaseToken } = await f.open()
  for (const principal of [delegator(f.org), delegation(f.org)]) await w.world.policy.revoke(f.org.id, principal, [action as PolicyAction], languages)
  const call = (toolCallId: string) => service.callRunTool(f.worker, { runId, leaseToken, stepIndex: 0, toolCallId, tool, args })
  expect(refusal(await call("other-kind"))).toBe("invalid_input")
  expect(await runRow(w, f.org.id, runId)).toMatchObject({ state: "running" })
  expect((await inStore(w, tx => tx.listRunToolCalls(f.org.id, runId))).map(row => [row.toolCallId, row.situation])).toEqual([["other-kind", "invalid_input"]])
  expect(refusal(await call("one-more"))).toBe("conflict:tool_call_limit")
})

it("item 5: regenerating an operation created by a run is refused without an effect; 0.2 operations still regenerate", async () => {
  const f = await fixture(w, { task: "translation" })
  const { runId, leaseToken } = await f.open()
  const proposed = unwrap(await service.callRunTool(f.worker, { runId, leaseToken, stepIndex: 0, toolCallId: "p", tool: "propose_translation", args: { result: content("T", "t") } }))
  const { operationId } = (proposed as unknown as { result: { operationId: string } }).result
  const request = { intentId: "again", sourceRevisionId: f.e1, targetBaseRevisionId: f.p1 }
  const before = await footprint(w, f.org.id)
  expect(refusal(await service.regenerateTranslation(f.editor, { previousOperationId: operationId, ...request }))).toBe("conflict")
  expect(await footprint(w, f.org.id)).toEqual(before)
  // A caller without the permissions learns nothing about where the operation came from.
  expect(refusal(await service.regenerateTranslation({ ...f.editor, actor: { id: "stranger", kind: "human" } }, { previousOperationId: operationId, ...request }))).toBe("access_denied")

  const legacy = unwrap(await service.requestTranslation(f.editor, {
    postId: f.postId, sourceLanguage: "en", sourceRevisionId: f.e1, targetLanguage: "pt-BR", targetBaseRevisionId: f.p1, agent,
  }))
  const again = unwrap(await service.regenerateTranslation(f.editor, { previousOperationId: legacy.operationId, ...request }))
  expect(again).toMatchObject({ created: true, status: "requested" })
  expect(unwrap(await service.regenerateTranslation(f.editor, { previousOperationId: legacy.operationId, ...request }))).toMatchObject({ operationId: again.operationId, created: false })
})

const nested = (levels: number, wrap: (inner: unknown) => unknown) => {
  let value: unknown = 1
  for (let level = 0; level < levels; level++) value = wrap(value)
  return value
}

it("item 6: arguments nested thousands of levels deep are an invalid call instead of a crash", async () => {
  const f = await fixture(w)
  const { runId, leaseToken } = await f.open()
  const call = (toolCallId: string, tool: string, args: unknown) => service.callRunTool(f.worker, { runId, leaseToken, stepIndex: 0, toolCallId, tool, args })
  const deep = [
    ["list", "host:lookup", { term: nested(50_000, inner => [inner]) }],
    ["object", "mcp:crm/send", nested(50_000, inner => ({ note: inner }))],
    ["document", "propose_revision", { content: { ...content("D", "d"), document: nested(50_000, inner => ({ type: "doc", content: [inner] })) } }],
    ["read", "read_task_variant", { language: nested(5_000, inner => [inner]) }],
  ] as const
  for (const [toolCallId, tool, args] of deep) {
    expect(refusal(await call(toolCallId, tool, args)), toolCallId).toBe("invalid_input")
    // The same call gets the same answer, without another row.
    expect(refusal(await call(toolCallId, tool, args)), toolCallId).toBe("invalid_input")
  }
  expect((await inStore(w, tx => tx.listRunToolCalls(f.org.id, runId))).map(row => row.situation)).toEqual(Array(4).fill("invalid_input"))
  expect(await runRow(w, f.org.id, runId)).toMatchObject({ state: "running" })
  // A refused caller still learns nothing about the arguments.
  await revokeExecution(w, f.org, `executor:${f.worker.actor.id}`)
  expect(refusal(await call("refused", "host:lookup", deep[0][2]))).toBe("access_denied")
  expect(await events(w, f.org.id, "run.failed")).toEqual([])
})

it("item 6: a deeply nested task input is refused too", async () => {
  const f = await fixture(w)
  const task = { kind: "revision" as const, postId: f.postId, targetLanguage: "pt-BR", baseRevisionId: f.p1, input: { brief: nested(50_000, inner => [inner]) as never } }
  expect(refusal(await service.startRun(f.editor, { agentId: f.agentId, intentId: "deep", task }))).toBe("invalid_input")
})
